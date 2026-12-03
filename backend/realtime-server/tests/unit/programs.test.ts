import { expect, test } from "bun:test";
import { AUDIT_AREAS } from "../../src/modules/audit/decision-audit";
import { SOFTWARE_ENGINEER_CONTENT, softwareEngineerContent } from "../../src/modules/programs/default-content.mjs";
import { createPrograms, isPublicRole, roleStatus } from "../../src/modules/programs/programs.service";
import { ROLE_ART, ROLE_ILLUSTRATIONS, ROLE_PICTURES, changedRoleFields, emptyRoleContent, normalizeRoleContent, roleSlugProblem, rolePublishProblem, slugifyRole } from "../../src/modules/programs/role-content.mjs";
import { isTrackEnabled } from "../../src/modules/insights/insights.service";
import { DomainError, createInternshipDomain, type Principal } from "./domain";
import { createMemoryDb } from "./memory-mongo";
import { LAUNCHPAD_SEED_ID, launchpadRoles } from "../../src/modules/programs/launchpad-roles.mjs";
import { normalizeAssessmentConfig } from "../../src/modules/assessments/assessment-config.mjs";

const admin: Principal = { id: "admin", role: "company", staffRole: "admin", name: "Admin", email: "admin@example.test", applicationId: null, sessionVersion: 1 };
const staff = (id: string, permissions: string[]): Principal => ({ id, role: "company", staffRole: `ROLE-${id}`, permissions, name: id, email: `${id}@example.test`, applicationId: null, sessionVersion: 1 } as any);
let seq = 0;
const key = () => `program-key-${String(++seq).padStart(6, "0")}`;

/** `launchpad: true` leaves the one-time Launchpad role import to run, as on a first boot. */
function setup({ launchpad = false } = {}) {
  const store = createMemoryDb();
  store.seed("test_programs", [{ _id: "software-engineer", name: "Software Engineer Intern", fee: 0, stipend: 5000, enabled: true }]);
  store.seed("test_settings", [{ _id: "program", programEnabled: true, compensationMode: "both" }, ...(launchpad ? [] : [{ _id: LAUNCHPAD_SEED_ID }])]);
  const editor = staff("editor", ["programs.view", "programs.edit"]), viewer = staff("viewer", ["programs.view"]), publisher = staff("publisher", ["programs.view", "programs.edit", "programs.publish"]);
  store.seed("test_accounts", [admin, editor, viewer, publisher].map(p => ({ _id: p.id, role: "company", staffRole: p.staffRole, sessionVersion: 1, email: p.email, name: p.name })));
  const domain = createInternshipDomain({ db: store.db as any, client: store.client as any, prefix: "test_", github: null, quidlo: null, slack: null });
  const seedRoles = () => createPrograms({
    collection: (name: string) => store.db.collection(`test_${name}`) as any,
    transact: async (_key, _actor, _input, fn) => fn({} as any),
    publicSettings: async () => ({}), onChange: () => {},
  }).seed();
  const run = (method: string, params: Record<string, unknown> = {}, actor: Principal = admin) => domain.execute(method, params, actor, key());
  return { store, domain, run, seedRoles, editor, viewer, publisher };
}
const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp) => {
  const error = await promise.then(() => null, e => e);
  expect(error).toBeInstanceOf(DomainError);
  expect(error.code).toBe(code);
  if (message) expect(error.message).toMatch(message);
};

test("role content is cleaned, limited and checked", () => {
  const cleaned = normalizeRoleContent({
    name: "  Sales   Executive Intern ", accent: "#AABBCC", art: "trophy", evil: "$where",
    benefits: [" Earn ", "", "  ", "Learn"], faq: [{ question: "Is it remote?", answer: "Yes." }, { question: "Is it remote?", answer: "Still yes." }, { question: "", answer: "" }],
    prerequisites: [{ icon: "phone", title: "A phone", text: "For calls." }, { title: "", text: "" }],
    form: { linkedin: "hidden" }, seo: { keywords: ["sales", ""] },
  });
  expect(cleaned.name).toBe("Sales Executive Intern");
  expect(cleaned.accent).toBe("#aabbcc");
  expect((cleaned as any).evil).toBeUndefined();
  expect(cleaned.benefits).toEqual(["Earn", "Learn"]);
  expect(cleaned.faq.map((row: any) => row.id)).toEqual(["is-it-remote", "is-it-remote-2"]);
  expect(cleaned.prerequisites).toEqual([{ icon: "phone", title: "A phone", text: "For calls." }]);
  expect(cleaned.form).toEqual({ linkedin: "hidden", github: "optional", videoUrl: "optional" });
  expect(cleaned.seo.keywords).toEqual(["sales"]);
  expect(cleaned.ctaLabel).toBe("Apply now");
  expect(() => normalizeRoleContent({ name: "" })).toThrow("role name");
  expect(() => normalizeRoleContent({ name: "x", accent: "blue" })).toThrow("accent");
  expect(() => normalizeRoleContent({ name: "x", art: "skull" })).toThrow("illustrations");
  expect(() => normalizeRoleContent({ name: "x", summary: "y".repeat(281) })).toThrow("280");
  expect(() => normalizeRoleContent({ name: "x", benefits: Array(21).fill("b") })).toThrow("20 items");
  expect(() => normalizeRoleContent({ name: "x", form: { github: "maybe" } })).toThrow("required, optional or hidden");
  expect(() => normalizeRoleContent({ name: "x", gallery: [{ mediaId: "MED-1", alt: "" }] })).toThrow("gallery image 1");
  expect(() => normalizeRoleContent({ name: "x", coverImageId: "../../etc/passwd" })).toThrow("media library");
  expect(() => normalizeRoleContent({ name: "x", prerequisites: [{ icon: "skull", title: "t" }] })).toThrow("icons");
  // Description keeps its line breaks; control characters are removed.
  expect(normalizeRoleContent({ name: "x", description: "Line one\r\nLine\u0007 two" }).description).toBe("Line one\nLine two");
  expect(rolePublishProblem(normalizeRoleContent({ name: "x" }))?.field).toBe("summary");
  expect(rolePublishProblem(normalizeRoleContent({ name: "x", summary: "s", art: "", coverImageId: "MED-1" }))?.field).toBe("coverAlt");
  expect(rolePublishProblem(normalizeRoleContent({ name: "x", summary: "s" }))?.field).toBe("art");
  expect(rolePublishProblem(normalizeRoleContent({ name: "x", summary: "s", art: "book" }))).toBeNull();
  expect(changedRoleFields({ name: "a", summary: "b" }, { name: "a", summary: "c", art: "book" })).toEqual(["art", "summary"]);
});

test("web addresses come from names and avoid reserved words", () => {
  expect(slugifyRole("Business Development Executive (Intern)")).toBe("business-development-executive-intern");
  expect(slugifyRole("Café Ops — Intern")).toBe("cafe-ops-intern");
  expect(roleSlugProblem("sales-executive")).toBeNull();
  expect(roleSlugProblem("ab")).toMatch("3 to 60");
  expect(roleSlugProblem("Sales")).toMatch("lowercase");
  expect(roleSlugProblem("sales--exec")).toMatch("single hyphens");
  expect(roleSlugProblem("apply")).toMatch("reserved");
});

test("the original role's content is valid and matches the old careers page", () => {
  expect(normalizeRoleContent(softwareEngineerContent())).toEqual(softwareEngineerContent());
  expect(rolePublishProblem(SOFTWARE_ENGINEER_CONTENT)).toBeNull();
  expect(SOFTWARE_ENGINEER_CONTENT.summary).toBe("Build production-minded software and AI-powered products through hands-on engineering, mentorship, and real-world projects.");
  expect(SOFTWARE_ENGINEER_CONTENT.benefits).toHaveLength(5);
  expect(SOFTWARE_ENGINEER_CONTENT.paidBenefits).toHaveLength(4);
  expect(SOFTWARE_ENGINEER_CONTENT.prerequisites.map(row => row.title)).toEqual(["Access to a computer", "Reliable internet", "Program commitment", "Clear communication", "Drive to learn"]);
  expect(emptyRoleContent("New").form.linkedin).toBe("required");
});

test("seeding gives the original role content once, without touching its live settings", async () => {
  const { store, seedRoles } = setup();
  store.collection("test_programs").rows[0].name = "Software Engineering Intern";
  await seedRoles();
  await seedRoles();
  const program = store.collection("test_programs").rows[0];
  expect(program).toMatchObject({ status: "published", version: 1, publishedRevision: 1, enabled: true, fee: 0, stipend: 5000 });
  const content = store.collection("test_program_content").rows;
  expect(content).toHaveLength(1);
  expect(content[0].published.name).toBe("Software Engineering Intern");
  expect(content[0].draft).toEqual(content[0].published);
  expect(store.collection("test_program_revisions").rows.map(row => row._id)).toEqual(["software-engineer:1"]);
  // A later edit isn't overwritten by another boot.
  content[0].draft.summary = "Edited";
  await seedRoles();
  expect(store.collection("test_program_content").rows[0].draft.summary).toBe("Edited");
});

test("a role goes from draft to published, with versions, revisions and an audit trail", async () => {
  const { store, domain, run, seedRoles } = setup();
  await seedRoles();
  const created = await run("program.create", { name: "Sales Executive Intern" });
  expect(created).toMatchObject({ id: "sales-executive-intern", status: "draft", version: 1, enabled: false, order: 1, hasUnpublishedChanges: true });
  await rejects(run("program.create", { name: "Sales Executive Intern" }), "CONFLICT", /already uses/);
  await rejects(run("program.create", { name: "x", slug: "apply" }), "INVALID_REQUEST", /reserved/);

  // Drafts stay out of the public snapshot, the catalog and intake.
  const publicIds = async () => ((await domain.execute("intern.public", {}, null, "")) as any).programs.map((row: any) => row.id);
  expect(await publicIds()).toEqual(["software-engineer"]);
  expect((await domain.roleCatalog()).data.roles.map((row: any) => row.id)).toEqual(["software-engineer"]);
  expect((await run("program.list")).items.map((row: any) => [row.id, row.status])).toEqual([["software-engineer", "published"], ["sales-executive-intern", "draft"]]);
  await rejects(run("program.configure", { programId: "sales-executive-intern", fee: 0, stipend: 0, enabled: true }), "CONFLICT", /Publish this role/);
  await rejects(run("program.publish", { id: "sales-executive-intern", expectedVersion: 1 }), "INVALID_REQUEST", /summary/);

  const draft = { ...emptyRoleContent("Sales Executive Intern"), summary: "Sell real products with mentors.", benefits: ["Commission coaching"] };
  const saved = await run("program.saveDraft", { id: "sales-executive-intern", expectedVersion: 1, draft });
  expect(saved).toMatchObject({ version: 2, hasUnpublishedChanges: true, summary: "Sell real products with mentors." });
  await rejects(run("program.saveDraft", { id: "sales-executive-intern", expectedVersion: 1, draft }), "CONFLICT", /Someone else changed/);

  const published = await run("program.publish", { id: "sales-executive-intern", expectedVersion: 2, note: "Launch" });
  expect(published).toMatchObject({ status: "published", version: 3, publishedRevision: 1, hasUnpublishedChanges: false });
  await rejects(run("program.publish", { id: "sales-executive-intern", expectedVersion: 3 }), "CONFLICT", /Nothing has changed/);
  expect(await publicIds()).toEqual(["software-engineer", "sales-executive-intern"]);
  const catalog = (await domain.roleCatalog()).data;
  expect(catalog.roles[1]).toMatchObject({ id: "sales-executive-intern", slug: "sales-executive-intern", revision: 1, enabled: false, content: { summary: "Sell real products with mentors." } });

  // Editing a published role changes only the draft until it is published again.
  await run("program.saveDraft", { id: "sales-executive-intern", expectedVersion: 3, draft: { ...draft, name: "Sales Intern", summary: "New summary" } });
  expect((await domain.roleCatalog()).data.roles[1].content.summary).toBe("Sell real products with mentors.");
  let detail = await run("program.get", { id: "sales-executive-intern" });
  expect(detail).toMatchObject({ name: "Sales Executive Intern", draftName: "Sales Intern", hasUnpublishedChanges: true, version: 4 });
  await run("program.publish", { id: "sales-executive-intern", expectedVersion: 4 });
  detail = await run("program.get", { id: "sales-executive-intern" });
  expect(detail).toMatchObject({ name: "Sales Intern", publishedRevision: 2 });
  expect(detail.revisions.map((row: any) => [row.revision, row.note])).toEqual([[2, ""], [1, "Launch"]]);

  // Restore an old revision into the draft, then throw the draft away again.
  const restored = await run("program.restore", { id: "sales-executive-intern", expectedVersion: 5, revision: 1 });
  expect(restored).toMatchObject({ hasUnpublishedChanges: true, draft: { summary: "Sell real products with mentors." } });
  const discarded = await run("program.discardDraft", { id: "sales-executive-intern", expectedVersion: 6 });
  expect(discarded).toMatchObject({ hasUnpublishedChanges: false, draft: { summary: "New summary" } });

  // Opening it to applicants is immediate and audited.
  await run("program.configure", { programId: "sales-executive-intern", fee: 0, stipend: 8000, enabled: true });
  expect((await domain.roleCatalog()).data.roles[1]).toMatchObject({ enabled: true, stipend: 8000 });

  // Archiving hides it and closes applications; restoring leaves it closed.
  await run("program.archive", { id: "sales-executive-intern", expectedVersion: 7 });
  expect(await publicIds()).toEqual(["software-engineer"]);
  await rejects(run("program.configure", { programId: "sales-executive-intern", fee: 0, stipend: 0, enabled: false }), "CONFLICT", /Restore/);
  await rejects(run("program.saveDraft", { id: "sales-executive-intern", expectedVersion: 8, draft }), "CONFLICT", /Restore/);
  const back = await run("program.unarchive", { id: "sales-executive-intern", expectedVersion: 8 });
  expect(back).toMatchObject({ status: "published", enabled: false });
  await rejects(run("program.delete", { id: "sales-executive-intern" }), "CONFLICT", /Archive it instead/);

  const audit = store.collection("test_staff_audit").rows.map(row => row.action);
  expect(audit).toEqual(expect.arrayContaining(["program.created", "program.saved", "program.published", "program.restored", "program.discarded", "program.configured", "program.archived", "program.unarchived"]));
  expect(audit.every(action => AUDIT_AREAS.programs.test(action))).toBe(true);
  expect(audit.some(action => AUDIT_AREAS.staff.test(action))).toBe(false);
});

test("copying, ordering and deleting roles", async () => {
  const { domain, run, seedRoles } = setup();
  await seedRoles();
  const copy = await run("program.create", { name: "Business Development Executive", copyFrom: "software-engineer" });
  expect(copy).toMatchObject({ id: "business-development-executive", draftName: "Business Development Executive", summary: SOFTWARE_ENGINEER_CONTENT.summary });
  await rejects(run("program.reorder", { ids: ["software-engineer"] }), "CONFLICT", /changed/);
  await run("program.reorder", { ids: ["business-development-executive", "software-engineer"] });
  expect((await run("program.list")).items.map((row: any) => row.id)).toEqual(["business-development-executive", "software-engineer"]);
  // A never-published role without applications can be deleted; the original role never can.
  expect(await run("program.delete", { id: "business-development-executive" })).toEqual({ id: "business-development-executive", deleted: true });
  await rejects(run("program.delete", { id: "software-engineer" }), "CONFLICT");
  expect((await run("program.list")).items.map((row: any) => row.id)).toEqual(["software-engineer"]);
  await rejects(domain.execute("program.get", { id: "business-development-executive" }, admin, ""), "NOT_FOUND");
});

test("permissions: view, edit and publish are separate; delete stays with admins", async () => {
  const { run, seedRoles, editor, viewer, publisher } = setup();
  await seedRoles();
  expect((await run("program.list", {}, viewer)).items).toHaveLength(1);
  await rejects(run("program.create", { name: "Ops Intern" }, viewer), "FORBIDDEN");
  const created = await run("program.create", { name: "Ops Intern" }, editor);
  await run("program.saveDraft", { id: created.id, expectedVersion: 1, draft: { ...emptyRoleContent("Ops Intern"), summary: "Run operations." } }, editor);
  await rejects(run("program.publish", { id: created.id, expectedVersion: 2 }, editor), "FORBIDDEN");
  await rejects(run("program.configure", { programId: "software-engineer", fee: 0, stipend: 0, enabled: false }, editor), "FORBIDDEN");
  await run("program.publish", { id: created.id, expectedVersion: 2 }, publisher);
  await rejects(run("program.delete", { id: created.id }, publisher), "FORBIDDEN");
  await rejects(run("program.list", {}, staff("nobody", ["overview.read"])), "FORBIDDEN");
});

test("preview links show the draft for 15 minutes only", async () => {
  const { store, domain, run, seedRoles } = setup();
  await seedRoles();
  const role = await run("program.create", { name: "Design Intern" });
  await run("program.saveDraft", { id: role.id, expectedVersion: 1, draft: { ...emptyRoleContent("Design Intern"), summary: "Draft summary" } });
  const { token, slug } = await domain.execute("program.previewToken", { id: role.id }, admin, "");
  expect(slug).toBe("design-intern");
  expect((await domain.rolePreview(token)).role).toMatchObject({ id: "design-intern", status: "draft", preview: true, content: { summary: "Draft summary" } });
  await rejects(domain.rolePreview("not-a-token"), "NOT_FOUND", /expired/);
  store.collection("test_program_previews").rows[0].expiresAt = new Date(Date.now() - 1000);
  await rejects(domain.rolePreview(token), "NOT_FOUND", /expired/);
});

test("a program row without a status predates roles and counts as published", () => {
  expect(roleStatus({ _id: "x" })).toBe("published");
  expect(roleStatus({ _id: "x", status: "draft" })).toBe("draft");
  expect(isPublicRole({ _id: "x", status: "archived" })).toBe(false);
  // Insights never count a draft or archived role, even when it is switched on.
  expect(isTrackEnabled({ enabled: true, fee: 0, stipend: 0 }, "both")).toBe(true);
  expect(isTrackEnabled({ enabled: true, fee: 0, stipend: 0, status: "draft" }, "both")).toBe(false);
  expect(isTrackEnabled({ enabled: true, fee: 0, stipend: 0, status: "archived" }, "both")).toBe(false);
});

test("a role's own duration and schedules are set at once, checked and audited", async () => {
  const { store, run, seedRoles, editor, publisher } = setup();
  await seedRoles();
  await rejects(run("program.setTerms", { id: "software-engineer", duration: "3 months" }, editor), "FORBIDDEN");
  await rejects(run("program.setTerms", { id: "software-engineer", duration: "a while" }, publisher), "INVALID_REQUEST", /days, weeks/);
  await rejects(run("program.setTerms", { id: "software-engineer", schedules: ["weekends"] }, publisher), "INVALID_REQUEST", /Part-time/);
  const set = await run("program.setTerms", { id: "software-engineer", duration: "3 months", schedules: ["full_time"] }, publisher);
  expect(set.terms).toMatchObject({ duration: "3 calendar months", schedules: ["full_time"] });
  const publicRole = ((await run("intern.public", {})) as any).programs[0];
  expect(publicRole).toMatchObject({ duration: "3 calendar months", schedules: ["full_time"] });
  // Both schedules is the same as no restriction; no duration means the shared one.
  const cleared = await run("program.setTerms", { id: "software-engineer", duration: "", schedules: ["full_time", "part_time"] }, publisher);
  expect(cleared.terms).toMatchObject({ duration: null, schedules: [] });
  expect(store.collection("test_staff_audit").rows.filter(row => row.action === "program.termsSet")).toHaveLength(2);
});

test("a role lists where remote applicants can be: India by default, names only, at least one", () => {
  expect(normalizeRoleContent(emptyRoleContent("Sales Intern")).seo.applicantCountries).toEqual(["India"]);
  // Content saved before the setting existed gets the default.
  expect(normalizeRoleContent({ ...emptyRoleContent("Sales Intern"), seo: { title: "" } }).seo.applicantCountries).toEqual(["India"]);
  expect(normalizeRoleContent({ ...emptyRoleContent("Sales Intern"), seo: { applicantCountries: [] } }).seo.applicantCountries).toEqual(["India"]);
  expect(normalizeRoleContent({ ...emptyRoleContent("Sales Intern"), seo: { applicantCountries: [" India ", "Sri Lanka", "India", "Côte d'Ivoire"] } }).seo.applicantCountries).toEqual(["India", "Sri Lanka", "Côte d'Ivoire"]);
  expect(() => normalizeRoleContent({ ...emptyRoleContent("Sales Intern"), seo: { applicantCountries: ["<b>India</b>"] } })).toThrow("country");
  expect(() => normalizeRoleContent({ ...emptyRoleContent("Sales Intern"), seo: { applicantCountries: Array.from({ length: 11 }, (_, i) => `Country${"x".repeat(i)}`) } })).toThrow("10");
});

test("the Launchpad roles are valid, publishable and say what the plan says", () => {
  const roles = launchpadRoles();
  expect(roles.map((role: any) => role.id)).toEqual(["business-development", "social-media-creative-content", "seo-organic-growth"]);
  for (const role of roles as any[]) {
    expect(roleSlugProblem(role.id)).toBeNull();
    const content = normalizeRoleContent(role.content);
    expect(rolePublishProblem(content)).toBeNull();
    expect(content.paidBenefits).toEqual([]);
    expect(content.faq.map((row: any) => row.id)).toContain("work");
    expect(content.screening.focus.length).toBeGreaterThan(100);
    expect(role.terms).toEqual({ durationSpec: { quantity: 1, unit: "months" }, schedules: ["part_time"] });
    expect(role.assignment.title.length).toBeLessThanOrEqual(160);
    const config = normalizeAssessmentConfig(role.assignment);
    expect(config.deliverables.some((item: any) => item.type === "github")).toBe(false);
    expect(config.deliverables.map((item: any) => item.id)).toEqual(role.assignment.deliverables.map((item: any) => item.id));
  }
  expect(normalizeRoleContent(roles[0].content).form).toEqual({ linkedin: "required", github: "hidden", videoUrl: "optional" });
  expect(normalizeRoleContent(roles[1].content).form).toEqual({ linkedin: "optional", github: "required", videoUrl: "optional", githubLabel: "Portfolio or work samples" });
});

test("a role can rename its link field; an empty name is dropped", () => {
  expect(normalizeRoleContent({ name: "x", form: { githubLabel: "  Portfolio   link " } }).form.githubLabel).toBe("Portfolio link");
  expect("githubLabel" in normalizeRoleContent({ name: "x", form: { githubLabel: "  " } }).form).toBe(false);
  expect(() => normalizeRoleContent({ name: "x", form: { githubLabel: "p".repeat(61) } })).toThrow("60");
});

test("seeding adds the Launchpad roles once, as closed drafts with their own assignment", async () => {
  const { store, seedRoles } = setup({ launchpad: true });
  // A role staff already made at one of the addresses is kept as it is.
  store.seed("test_programs", [{ _id: "seo-organic-growth", name: "Our SEO role", status: "draft", order: 4 }]);
  await seedRoles();
  await seedRoles();
  const programs = store.collection("test_programs").rows;
  expect(programs.map((row: any) => row._id).sort()).toEqual(["business-development", "seo-organic-growth", "social-media-creative-content", "software-engineer"]);
  const added: any = programs.find((row: any) => row._id === "business-development");
  expect(added).toMatchObject({ name: "Business Development Intern", status: "draft", enabled: false, fee: 0, stipend: 0, publishedRevision: 0, draftDirty: true, terms: { durationSpec: { quantity: 1, unit: "months" }, schedules: ["part_time"] } });
  expect(added.order).toBeGreaterThan(4);
  expect((programs.find((row: any) => row._id === "seo-organic-growth") as any).name).toBe("Our SEO role");
  const content = store.collection("test_program_content").rows;
  expect(content.find((row: any) => row._id === "social-media-creative-content")).toMatchObject({ published: null, draft: { name: "Social Media & Creative Content Intern" } });
  expect(content.some((row: any) => row._id === "seo-organic-growth")).toBe(false);
  const settings = store.collection("test_settings").rows;
  expect(settings.find((row: any) => row._id === "assessment:business-development")).toMatchObject({ title: "Day-1 Assignment: Business Research Exercise" });
  expect(settings.some((row: any) => row._id === "assessment:seo-organic-growth")).toBe(false);
  expect(settings.some((row: any) => row._id === LAUNCHPAD_SEED_ID)).toBe(true);
  // Nothing new is public.
  expect(programs.filter((row: any) => isPublicRole(row)).map((row: any) => row._id)).toEqual(["software-engineer"]);
  // A role deleted later stays deleted.
  const rows = store.collection("test_programs").rows;
  rows.splice(rows.findIndex((row: any) => row._id === "business-development"), 1);
  await seedRoles();
  expect(store.collection("test_programs").rows.some((row: any) => row._id === "business-development")).toBe(false);
});

test("role artwork: two 3D illustrations plus icon emblems, and the Launchpad roles use emblems", () => {
  expect(ROLE_ILLUSTRATIONS).toEqual(["book", "trophy"]);
  expect(new Set(ROLE_ART).size).toBe(ROLE_ART.length);
  for (const name of ["code", "handshake", "megaphone", "search", "growth"]) expect(normalizeRoleContent({ name: "x", art: name }).art).toBe(name);
  expect(() => normalizeRoleContent({ name: "x", art: "skull" })).toThrow("illustrations");
  const roles = launchpadRoles() as any[];
  expect(roles.map(role => role.content.art)).toEqual(["handshake-3d", "megaphone-3d", "search-3d"]);
  expect(ROLE_PICTURES.every(name => ROLE_ART.includes(name))).toBe(true);
  expect(softwareEngineerContent().art).toBe("laptop-3d");
  // The role page prints "About the role" itself, so a description starts with text, not a heading.
  for (const role of roles) expect(role.content.description.startsWith("#")).toBe(false);
});
