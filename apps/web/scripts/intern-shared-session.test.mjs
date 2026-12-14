// One sign-in per browser: tabs share the refresh cookie's context, renew it one
// at a time (the cookie rotates on every use), and hear about sign-in/out elsewhere.
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

globalThis.crypto ||= webcrypto;
const memoryStorage = () => { const map = new Map(); return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) }; };
const browser = memoryStorage();
globalThis.localStorage = browser;
globalThis.sessionStorage = memoryStorage();

// A first-come, first-served lock like the browser's Web Locks API.
let chain = Promise.resolve(), held = 0, mostHeld = 0;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request(_name, run) {
  const turn = chain.then(async () => { held++; mostHeld = Math.max(mostHeld, held); try { return await run(); } finally { held--; } });
  chain = turn.catch(() => {});
  return turn;
} } } });

let tabs = 0;
const openTab = () => import(`../src/lib/intern-client.mjs?tab=${++tabs}`);
const ok = data => ({ ok: true, async json() { return { ok: true, data }; } });
const reset = () => { browser.map.clear(); globalThis.sessionStorage = memoryStorage(); mostHeld = 0; };

test("a new tab uses the same sign-in context as the tab that signed in", async () => {
  reset();
  const contexts = [];
  globalThis.fetch = async (_url, options) => { contexts.push(options.headers["X-Intern-Context"]); return ok({ token: "token", account: { id: "A" } }); };
  const first = await openTab();
  await first.internAuth("login", { email: "test@example.invalid", password: "test" });
  globalThis.sessionStorage = memoryStorage(); // a new tab starts with empty tab storage
  const second = await openTab();
  await second.refreshInternSession();
  assert.equal(contexts.length, 2);
  assert.match(contexts[0], /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(contexts[1], contexts[0]);
});

test("a tab signed in before the upgrade keeps its session and shares it", async () => {
  reset();
  const legacy = "legacytabcontext0123456789abcdef";
  globalThis.sessionStorage.setItem("olentra_intern_context_v1", legacy);
  const contexts = [];
  globalThis.fetch = async (_url, options) => { contexts.push(options.headers["X-Intern-Context"]); return ok({ token: "token" }); };
  const tab = await openTab();
  await tab.refreshInternSession();
  assert.equal(contexts[0], legacy);
  assert.equal(browser.getItem("olentra_intern_context_v1"), legacy);
});

test("tabs renew one at a time, each with the attempt ID current when its turn comes", async () => {
  reset();
  const sent = []; let inFlight = 0, overlap = false;
  globalThis.fetch = async (_url, options) => {
    if (++inFlight > 1) overlap = true;
    sent.push(options.headers["X-Intern-Refresh-Request"]);
    await new Promise(done => setTimeout(done, 5));
    inFlight--;
    return ok({ token: `token-${sent.length}` });
  };
  const [first, second] = [await openTab(), await openTab()];
  await Promise.all([first.refreshInternSession(), second.refreshInternSession()]);
  assert.equal(overlap, false);
  assert.equal(mostHeld, 1);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0], sent[1]);
  assert.equal(browser.getItem("olentra_intern_refresh_attempt_v1"), null);
});

test("after a lost refresh response, the next tab repeats the same request ID", async () => {
  reset();
  const sent = [];
  globalThis.fetch = async (_url, options) => {
    sent.push(options.headers["X-Intern-Refresh-Request"]);
    if (sent.length === 1) throw new TypeError("response lost");
    return ok({ token: "recovered" });
  };
  const [first, second] = [await openTab(), await openTab()];
  await assert.rejects(first.refreshInternSession(), /response lost/);
  await second.refreshInternSession();
  assert.equal(sent[1], sent[0]);
  assert.equal(second.internToken(), "recovered");
});

test("signing out in one tab stops the others restoring the session", async () => {
  reset();
  globalThis.fetch = async url => { if (url.endsWith("/logout")) throw new TypeError("offline"); return ok({ token: "token" }); };
  const [first, second] = [await openTab(), await openTab()];
  await first.internAuth("login", { email: "test@example.invalid", password: "test" });
  await assert.rejects(first.internAuth("logout"), /offline/);
  await assert.rejects(second.refreshInternSession(), error => error.code === "UNAUTHENTICATED");
});

test("other tabs hear about sign-in and sign-out, the acting tab does not", async () => {
  reset();
  globalThis.fetch = async () => ok({ token: "token" });
  const [acting, watching] = [await openTab(), await openTab()];
  const heardHere = [], heardElsewhere = [];
  const stopHere = acting.onInternSessionElsewhere(kind => heardHere.push(kind));
  const stopElsewhere = watching.onInternSessionElsewhere(kind => heardElsewhere.push(kind));
  try {
    await acting.internAuth("login", { email: "test@example.invalid", password: "test" });
    await acting.internAuth("logout");
    await new Promise(done => setTimeout(done, 20));
    assert.deepEqual(heardElsewhere, ["signed-in", "signed-out"]);
    // Each module instance stands in for a tab, so "here" hears the other instance's channel only.
    assert.deepEqual(heardHere, []);
  } finally { stopHere(); stopElsewhere(); }
});
