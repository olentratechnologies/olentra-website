import test from "node:test";
import assert from "node:assert/strict";
import { SOFTWARE_ENGINEER_CONTENT, emptyRoleContent, fetchRoleCatalog, normalizeRoleContent, rolesForPrograms } from "../src/lib/intern/roles.mjs";
import { canOpenInternSection, firstOpenInternSection, internDashboardHref } from "../src/components/intern/dashboard/staffAccess.js";
import { canRefreshInternWriteInBackground } from "../src/lib/intern-committed-write.mjs";
import { workspacePageTitle } from "../src/lib/intern/workspace-navigation.mjs";

const program = (id, order, extra = {}) => ({ id, name: id, order, fee: 0, stipend: 0, enabled: true, status: "published", ...extra });

test("cards follow the snapshot's programs, in order, with catalog content", () => {
  const sales = { ...emptyRoleContent("Sales Intern"), summary: "Sell." };
  const roles = rolesForPrograms([program("sales", 1), program("software-engineer", 0)], [{ id: "sales", content: sales }]);
  assert.deepEqual(roles.map((role) => role.id), ["software-engineer", "sales"]);
  // The original role falls back to its built-in content; the new one uses the catalog's.
  assert.equal(roles[0].content, SOFTWARE_ENGINEER_CONTENT);
  assert.equal(roles[1].content.summary, "Sell.");
  assert.equal(roles[1].program.id, "sales");
});

test("until the catalog arrives, only the original role shows (never a half-empty card)", () => {
  assert.deepEqual(rolesForPrograms([program("software-engineer", 0), program("sales", 1)], null).map((role) => role.id), ["software-engineer"]);
  assert.deepEqual(rolesForPrograms(undefined, undefined), []);
});

test("the catalog reader returns null instead of throwing when the service is down", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new Error("offline"); };
    assert.equal(await fetchRoleCatalog("http://localhost:3003"), null);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, data: { roles: [{ id: "x" }], settings: {} } }) });
    assert.deepEqual((await fetchRoleCatalog("http://localhost:3003/")).roles, [{ id: "x" }]);
    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
    assert.equal(await fetchRoleCatalog("http://localhost:3003"), null);
  } finally { globalThis.fetch = original; }
});

test("the built-in content passes the same validation the service uses", () => {
  assert.deepEqual(normalizeRoleContent(SOFTWARE_ENGINEER_CONTENT), JSON.parse(JSON.stringify(SOFTWARE_ENGINEER_CONTENT)));
});

test("the roles section needs programs.view, and role writes refresh in the background", () => {
  assert.equal(canOpenInternSection({ role: "company", staffRole: "admin" }, "roles"), true);
  assert.equal(canOpenInternSection({ role: "company", staffRole: "x", permissions: ["programs.view"] }, "roles"), true);
  assert.equal(canOpenInternSection({ role: "company", staffRole: "x", permissions: ["overview.read"] }, "roles"), false);
  for (const method of ["program.saveDraft", "program.publish", "program.create"]) assert.equal(canRefreshInternWriteInBackground(method), true);
  assert.equal(workspacePageTitle("/intern/dashboard/roles"), "Internship roles");
  assert.equal(workspacePageTitle("/intern/dashboard/roles/sales"), "Role editor");
});

test("assignment reviewers skip dashboard and staff pages they cannot open", () => {
  const reviewer = { role: "company", staffRole: "ROLE-reviewer", permissions: ["applications.read", "assignments.qualify"] };
  const navigation = [{ id: "dashboard" }, { id: "applications" }, { id: "public-assignments" }, { id: "staff" }];
  assert.equal(canOpenInternSection(reviewer, "dashboard"), false);
  assert.equal(canOpenInternSection(reviewer, "staff"), false);
  assert.equal(canOpenInternSection(reviewer, "applications"), true);
  assert.equal(firstOpenInternSection(reviewer, navigation), "applications");
  assert.equal(internDashboardHref("applications"), "/intern/dashboard/applications");
  assert.equal(internDashboardHref("dashboard"), "/intern/dashboard");
});

test("images are made at standard widths, never enlarged", async () => {
  const { targetWidths, mediaImage } = await import("../src/lib/intern/media-upload.mjs");
  assert.deepEqual(targetWidths(4000), [480, 960, 1600]);
  assert.deepEqual(targetWidths(1200), [480, 960]);
  assert.deepEqual(targetWidths(400), [400]);
  const image = mediaImage({ width: 960, height: 540, variants: [{ width: 960, path: "/intern/media/MED-1/960" }, { width: 480, path: "/intern/media/MED-1/480?exp=1&sig=x" }] }, "https://ws.example.test/");
  assert.equal(image.src, "https://ws.example.test/intern/media/MED-1/960");
  assert.equal(image.srcSet, "https://ws.example.test/intern/media/MED-1/480?exp=1&sig=x 480w, https://ws.example.test/intern/media/MED-1/960 960w");
  assert.equal(mediaImage(null), null);
});

test("an intern's cached results are kept apart per application they're working on", async () => {
  const { internQueryScope } = await import("../src/lib/intern-query-scope.mjs");
  const intern = { id: "ACC-1", role: "intern", sessionVersion: 1 };
  assert.notEqual(internQueryScope({ ...intern, applicationId: "OL-sales" }), internQueryScope({ ...intern, applicationId: "OL-engineering" }));
  assert.equal(internQueryScope({ ...intern, applicationId: "OL-sales" }), internQueryScope({ ...intern, applicationId: "OL-sales" }));
});

test("the careers page text: today's text when the catalog lacks it, staff wording in the FAQ, automatic answers kept", async () => {
  const { DEFAULT_CAREERS_CONTENT, careersPage, emphasize, mergeFaq } = await import("../src/lib/intern/careers-content.mjs");
  assert.deepEqual(careersPage(null), { ...DEFAULT_CAREERS_CONTENT, hero: { ...DEFAULT_CAREERS_CONTENT.hero } });
  const page = careersPage({ page: { hero: { title: "Careers" }, contactEmail: "" } });
  assert.equal(page.hero.title, "Careers");
  assert.equal(page.hero.tagline, DEFAULT_CAREERS_CONTENT.hero.tagline);
  assert.equal(page.contactEmail, DEFAULT_CAREERS_CONTENT.contactEmail);
  assert.equal(page.why, DEFAULT_CAREERS_CONTENT.why);

  const computed = [{ id: "duration", question: "How long?", answer: "2 months." }, { id: "remote" }, { id: "schedule" }, { id: "eligibility" }, { id: "stipend", question: "Paid?", answer: "No." }, { id: "certificate" }, { id: "process" }];
  // The built-in wording gives exactly today's questions, in today's order.
  const today = mergeFaq(computed, DEFAULT_CAREERS_CONTENT.faq.items);
  assert.deepEqual(today.map((item) => item.id), ["duration", "remote", "schedule", "eligibility", "stipend", "certificate", "process"]);
  assert.ok(today.every((item) => item.question && item.answer));
  // Staff reword one, remove one and add one: automatic answers stay put, new ones go last.
  const merged = mergeFaq(computed, [{ id: "remote", question: "Remote?", answer: "Always." }, { id: "process", question: "Next?", answer: "We email you." }, { id: "visa", question: "Visa?", answer: "Not needed." }, { id: "stipend", question: "Hijack", answer: "x" }]);
  assert.deepEqual(merged.map((item) => item.id), ["duration", "remote", "stipend", "process", "visa"]);
  assert.equal(merged[1].answer, "Always.");
  assert.equal(merged[2].answer, "No.");

  assert.deepEqual(emphasize("Join Olentra Technologies today", "Olentra Technologies"), [{ text: "Join ", strong: false }, { text: "Olentra Technologies", strong: true }, { text: " today", strong: false }]);
  assert.deepEqual(emphasize("No name here", "Olentra Technologies"), [{ text: "No name here", strong: false }]);
  for (const method of ["program.careers.saveDraft", "program.careers.publish"]) assert.equal(canRefreshInternWriteInBackground(method), true);
});

test("FAQ answers follow the listed roles' own lengths and forms", async () => {
  const { applyAnswer, durationAnswer, durationSummary } = await import("../src/lib/intern/faq-answers.mjs");
  const engineer = { name: "Software Engineer Intern", duration: null, schedules: [], form: { linkedin: "required" } };
  const creative = { name: "Social Media & Creative Content Intern", duration: "1 calendar month", schedules: ["part_time"], form: { linkedin: "optional" } };
  assert.equal(durationSummary([engineer], "2 calendar months"), "2 months");
  assert.equal(durationSummary([engineer, creative], "2 months"), "2 months or 1 month");
  assert.equal(durationSummary([], "2 months"), "2 months");
  assert.match(durationAnswer([engineer], "2 months"), /^Each internship runs for 2 months\. It combines/);
  assert.match(durationAnswer([engineer, creative], "2 months"), /^It depends on the role: Software Engineer Intern runs for 2 months and Social Media & Creative Content Intern runs for 1 month\. Each one combines/);
  assert.match(applyAnswer([engineer]), /^Apply to the Software Engineer Intern program and select a part-time or full-time schedule\. Complete the application form with your resume and LinkedIn profile\. An introduction/);
  assert.match(applyAnswer([creative]), /program\. Complete the application form with your resume\. An introduction/);
  const mixed = applyAnswer([engineer, creative]);
  assert.match(mixed, /^Choose the internship role that suits you and select/);
  assert.doesNotMatch(mixed, /LinkedIn/);
  assert.match(mixed, /portfolio or work samples/);
});

test("several roles: the heading above the cards falls back to the built-in wording, and a role's colour is always a safe one", async () => {
  const { DEFAULT_CAREERS_CONTENT, careersPage } = await import("../src/lib/intern/careers-content.mjs");
  const { ROLE_ART, ROLE_ILLUSTRATIONS, roleAccentStyle } = await import("../src/lib/intern/roles.mjs");
  assert.deepEqual(careersPage({ page: { hero: { title: "Careers" } } }).roles, DEFAULT_CAREERS_CONTENT.roles);
  assert.deepEqual(careersPage({ page: { roles: { eyebrow: "", title: "Pick a role", intro: "" } } }).roles, { eyebrow: "", title: "Pick a role", intro: "" });
  assert.deepEqual(roleAccentStyle("#DB2777"), { "--role-accent": "#DB2777" });
  assert.deepEqual(roleAccentStyle("red;background:url(x)"), { "--role-accent": "#2583ff" });
  assert.deepEqual(roleAccentStyle(undefined), { "--role-accent": "#2583ff" });
  assert.ok(ROLE_ILLUSTRATIONS.every((name) => ROLE_ART.includes(name)));
});

test("every artwork name staff can pick is drawn: an illustration on the art sheet or an emblem icon", async () => {
  const { readFile } = await import("node:fs/promises");
  const { ROLE_ART, ROLE_ILLUSTRATIONS, ROLE_PICTURES } = await import("../src/lib/intern/roles.mjs");
  const { existsSync } = await import("node:fs");
  const source = await readFile(new URL("../src/components/intern/RoleArt.jsx", import.meta.url), "utf8");
  const emblems = new Set([...source.slice(source.indexOf("ROLE_EMBLEMS = {"), source.indexOf("};", source.indexOf("ROLE_EMBLEMS = {"))).matchAll(/([a-z]+):/g)].map((match) => match[1]));
  const sheet = await readFile(new URL("../src/components/intern/ReferenceArt.jsx", import.meta.url), "utf8");
  const picture = (name) => existsSync(new URL(`../public/images/intern/roles/${name.replace(/-3d$/, "")}.webp`, import.meta.url));
  for (const name of ROLE_ART) assert.ok(ROLE_PICTURES.includes(name) ? picture(name) : ROLE_ILLUSTRATIONS.includes(name) ? sheet.includes(`${name}: [`) : emblems.has(name), `no artwork for "${name}"`);
});

test("commission overrides zero stipend in role copy and mixed listings", async () => {
  const { stipendAnswer, withRolePay } = await import("../src/lib/intern/faq-answers.mjs");
  const role = { name: "Business Development Intern", payType: "commission", stipend: 0 };
  const template = "- **Unpaid internship:** there is no stipend, salary or other payment.";
  const content = { description: template, faq: [{ id: "paid", answer: "This is unpaid." }] };
  const updated = withRolePay({ ...role, content }).content;
  assert.match(updated.description, /Commission-based/);
  assert.match(updated.faq[0].answer, /Commission-based/);
  assert.equal(withRolePay({ content }).content, content);
  assert.doesNotMatch(stipendAnswer([role]), /unpaid/i);
  const overview = stipendAnswer([role, { name: "Design", stipend: 0 }, { name: "SEO", stipend: 5000 }]);
  assert.match(overview, /Business Development Intern — Commission-based pay with no fixed stipend/);
  assert.match(overview, /Design is unpaid/);
  assert.match(overview, /₹5,000/);
});
