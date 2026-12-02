import test from "node:test";
import assert from "node:assert/strict";
import { SOFTWARE_ENGINEER_CONTENT, emptyRoleContent, fetchRoleCatalog, normalizeRoleContent, rolesForPrograms } from "../src/lib/intern/roles.mjs";
import { canOpenInternSection } from "../src/components/intern/dashboard/staffAccess.js";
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
