import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VIEW_AS_KEY, VIEW_AS_READS, VIEW_ONLY_MESSAGE, clearViewAs, readViewAs, viewAsHref, viewAsRequest, viewOnlyFailure } from "../src/lib/intern/view-as.mjs";

const memory = () => {
  const rows = new Map();
  return { rows, getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, String(value)), removeItem: key => rows.delete(key) };
};

test("the candidate comes from ?viewAs= and is remembered for this tab only", () => {
  const tab = memory();
  assert.equal(readViewAs(tab, "?viewAs=OL-abhi"), "OL-abhi");
  assert.equal(tab.getItem(VIEW_AS_KEY), "OL-abhi");
  // Moving between portal pages keeps it, with no query.
  assert.equal(readViewAs(tab, ""), "OL-abhi");
  clearViewAs(tab);
  assert.equal(readViewAs(tab, ""), null);
  // Anything that isn't an application id is ignored.
  assert.equal(readViewAs(tab, "?viewAs=../../etc"), null);
  assert.equal(readViewAs(tab, `?viewAs=${"x".repeat(121)}`), null);
  // Storage blocked: still works for this page.
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  assert.equal(readViewAs(blocked, "?viewAs=OL-abhi"), "OL-abhi");
  assert.equal(readViewAs(null, ""), null);
});

test("the view is kept in sessionStorage, never localStorage, so other tabs keep the admin's own workspace", () => {
  const source = readFileSync(new URL("../src/components/intern/InternshipProvider.jsx", import.meta.url), "utf8");
  assert.match(source, /const tabStorage = \(\) => \{ try \{ return sessionStorage;/);
  assert.doesNotMatch(source, /localStorage[^\n]*(VIEW_AS|viewAs)/);
});

test("reads go to the server as the candidate; writes never leave the tab", () => {
  assert.deepEqual(viewAsRequest("OL-abhi", "intern.snapshot", {}, false, { opened: true }), {
    method: "preview.read", params: { applicationId: "OL-abhi", method: "intern.snapshot", params: {}, opened: true },
  });
  assert.deepEqual(viewAsRequest("OL-abhi", "attendance.mine", { peek: true }), {
    method: "preview.read", params: { applicationId: "OL-abhi", method: "attendance.mine", params: { peek: true } },
  });
  for (const [method, write] of [["offer.accept", true], ["profile.update", true], ["notification.markRead", true], ["handbook.read", false], ["attendance.join", false], ["activity.notice.acknowledge", false], ["intern.snapshot", true]]) {
    assert.equal(viewAsRequest("OL-abhi", method, {}, write), null, method);
  }
  assert.deepEqual(viewOnlyFailure(), { ok: false, error: VIEW_ONLY_MESSAGE, code: "VIEW_ONLY" });
  assert.equal(viewAsHref("OL 1"), "/intern/portal?viewAs=OL%201");
});

test("the web's read list matches the server's, so nothing is offered that the server refuses", () => {
  const server = readFileSync(new URL("../../../backend/realtime-server/src/app/command-dispatcher.ts", import.meta.url), "utf8");
  const block = server.match(/export const PORTAL_PREVIEW_READS = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(block, "PORTAL_PREVIEW_READS not found in the dispatcher");
  const serverReads = [...block[1].matchAll(/"([^"]+)"/g)].map(match => match[1]).sort();
  assert.deepEqual([...VIEW_AS_READS].sort(), serverReads);
});
