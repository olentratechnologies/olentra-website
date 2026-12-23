import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NAV_GROUPS, groupNavigation } from "../src/components/intern/dashboard/command/nav-groups.mjs";

// The side menu's page list lives in InternshipProvider; read the ids from its source.
const provider = readFileSync(new URL("../src/components/intern/InternshipProvider.jsx", import.meta.url), "utf8");
const navigationSource = provider.match(/const navigation = \[(.*?)\];/s)?.[1] || "";
const pageIds = [...navigationSource.matchAll(/id:"([^"]+)"/g)].map((match) => match[1]);
const pages = pageIds.map((id) => ({ id, label: id }));

test("every side menu page is in exactly one group", () => {
  assert.ok(pageIds.length >= 21, "the provider's navigation list was read");
  const grouped = NAV_GROUPS.flatMap((group) => group.items);
  assert.equal(new Set(grouped).size, grouped.length, "no page is listed twice");
  assert.deepEqual([...grouped].sort(), [...pageIds].sort());
});

test("grouping keeps every page that was passed in, and nothing else", () => {
  const groups = groupNavigation(pages);
  assert.deepEqual(groups.flatMap((group) => group.items.map((item) => item.id)).sort(), [...pageIds].sort());
  assert.equal(groups.some((group) => group.id === "more"), false);
});

test("a staff role with a few pages gets only the groups it needs", () => {
  const mentor = groupNavigation([{ id: "projects" }, { id: "teams" }, { id: "interns" }]);
  assert.deepEqual(mentor.map((group) => group.id), ["interns", "work"]);
  assert.deepEqual(mentor[1].items.map((item) => item.id), ["projects", "teams"]);
  assert.deepEqual(groupNavigation([]), []);
});

test("a page that isn't in any group still shows, under More", () => {
  const groups = groupNavigation([{ id: "dashboard" }, { id: "something-new" }]);
  assert.deepEqual(groups.map((group) => group.id), ["overview", "more"]);
  assert.deepEqual(groups.at(-1).items, [{ id: "something-new" }]);
});
