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

// ---- A test account's portal, opened by an admin: its sign-in stays in its own tab ----

const at = url => { globalThis.location = new URL(url, "https://example.test"); };
const CONTEXT = "olentra_intern_context_v1", OWN = "olentra_intern_own_tab_v1";
/** Records each auth call as [action, context]; the sign-in each context holds is what the server's cookies would. */
function server() {
  const calls = [], cookies = new Map();
  globalThis.fetch = async (url, options) => {
    const action = url.split("/").at(-1), context = options.headers["X-Intern-Context"];
    calls.push([action, context]);
    if (action === "login") cookies.set(context, "admin");
    if (action === "verify-magic-link") cookies.set(context, "test");
    if (action === "logout") cookies.delete(context);
    if (action === "refresh" && !cookies.has(context)) return { ok: false, async json() { return { ok: false, error: { code: "UNAUTHENTICATED" } }; } };
    return ok({ token: `${cookies.get(context)}-token`, who: cookies.get(context) });
  };
  return { calls, cookies };
}
async function adminAndTestPortal({ sameTab = false } = {}) {
  reset(); at("/intern/login");
  const { cookies } = server();
  const admin = await openTab();
  await admin.internAuth("login", { email: "admin@example.invalid", password: "x" });
  const link = admin.ownTabSignInLink("https://example.test/intern/verify?token=abc.def-g_h");
  if (!sameTab) globalThis.sessionStorage = memoryStorage();
  at(link);
  const portal = await openTab();
  await assert.rejects(portal.refreshInternSession(), error => error.code === "UNAUTHENTICATED"); // never starts as the admin
  await portal.internAuth("verify-magic-link", { token: "abc.def-g_h" });
  return { cookies, admin, portal };
}

test("the link keeps its token and only adds the marker", async () => {
  const { ownTabSignInLink } = await openTab();
  const url = new URL(ownTabSignInLink("https://example.test/intern/verify?token=abc.def-g_h"));
  assert.equal(url.searchParams.get("token"), "abc.def-g_h");
  assert.equal(url.searchParams.get("tab"), "own");
});

for (const sameTab of [false, true]) test(`opening a test portal ${sameTab ? "in the admin's own tab" : "in a new tab"} leaves the admin's sign-in alone`, async () => {
  const { cookies, admin, portal } = await adminAndTestPortal({ sameTab });
  const shared = browser.getItem(CONTEXT);
  assert.equal(cookies.get(shared), "admin");
  assert.equal((await admin.refreshInternSession()).who, "admin");
  assert.equal((await portal.refreshInternSession()).who, "test");
  const portalStorage = globalThis.sessionStorage;
  // Reloading the portal tab elsewhere in the portal keeps the test account; any other tab is the admin.
  at("/intern/portal/attendance");
  assert.equal((await (await openTab()).refreshInternSession()).who, "test");
  globalThis.sessionStorage = memoryStorage(); at("/intern/dashboard");
  assert.equal((await (await openTab()).refreshInternSession()).who, "admin");
  assert.equal(browser.getItem(CONTEXT), shared);
  assert.equal([...browser.map.values()].includes(portalStorage.getItem(OWN)), false);
});

test("a test portal neither tells other tabs about its sign-in nor follows theirs", async () => {
  const { admin, portal } = await adminAndTestPortal();
  const heardByAdmin = [], heardByPortal = [];
  const stops = [admin.onInternSessionElsewhere(kind => heardByAdmin.push(kind)), portal.onInternSessionElsewhere(kind => heardByPortal.push(kind))];
  try {
    await portal.internAuth("verify-magic-link", { token: "abc.def-g_h" });
    await admin.internAuth("login", { email: "admin@example.invalid", password: "x" });
    await new Promise(done => setTimeout(done, 20));
    assert.deepEqual(heardByAdmin, []);
    assert.deepEqual(heardByPortal, []);
  } finally { stops.forEach(stop => stop()); }
});

test("signing out of a test portal signs out only the test account, and the tab rejoins the shared sign-in", async () => {
  const { cookies, admin, portal } = await adminAndTestPortal();
  const own = globalThis.sessionStorage.getItem(OWN);
  await portal.internAuth("logout");
  assert.equal(cookies.has(own), false);
  assert.equal(portal.internToken(), null);
  assert.equal(globalThis.sessionStorage.getItem(OWN), null);
  assert.equal((await admin.refreshInternSession()).who, "admin");
  at("/intern/login");
  assert.equal((await (await openTab()).refreshInternSession()).who, "admin");
});

test("if signing out can't reach the server, the tab stays signed out and the admin isn't affected", async () => {
  const { admin, portal } = await adminAndTestPortal();
  const online = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  await assert.rejects(portal.internAuth("logout"), /offline/);
  globalThis.fetch = online; at("/intern/portal");
  await assert.rejects((await openTab()).refreshInternSession(), error => error.code === "UNAUTHENTICATED");
  assert.equal(admin.internLogoutPending(), false);
  assert.equal((await admin.refreshInternSession()).who, "admin");
});

test("a password sign-in or an ordinary emailed link in that tab is shared as usual", async () => {
  const { cookies, portal } = await adminAndTestPortal();
  const shared = browser.getItem(CONTEXT), own = globalThis.sessionStorage.getItem(OWN);
  await portal.internAuth("login", { email: "admin@example.invalid", password: "x" });
  assert.equal(cookies.has(own), false);
  assert.equal(cookies.get(shared), "admin");

  const again = await adminAndTestPortal();
  at("/intern/verify?token=emailed");
  const emailed = await openTab();
  await emailed.internAuth("verify-magic-link", { token: "emailed" });
  assert.equal(again.cookies.get(browser.getItem(CONTEXT)), "test");
  assert.equal(globalThis.sessionStorage.getItem(OWN), null);
});

test("without tab storage the test sign-in still never touches the admin's", async () => {
  reset(); at("/intern/login");
  const { cookies } = server();
  await (await openTab()).internAuth("login", { email: "admin@example.invalid", password: "x" });
  globalThis.sessionStorage = undefined; at("/intern/verify?token=t&tab=own");
  await (await openTab()).internAuth("verify-magic-link", { token: "t" });
  assert.equal(cookies.get(browser.getItem(CONTEXT)), "admin");
  reset();
});
