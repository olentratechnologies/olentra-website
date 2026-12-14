// Company workspace sign-in against the realtime server's staff accounts.
// Access tokens stay in memory; the refresh credential is an HttpOnly cookie
// scoped to a browser-wide context, so every workspace tab shares one sign-in
// (the same model as the internship dashboard). Tabs take turns renewing it,
// because the cookie rotates on each use, and tell each other about sign-in/out.
const CONTEXT_KEY = "olentra_workspace_context_v1";
const REFRESH_ATTEMPT_KEY = "olentra_workspace_refresh_attempt_v1";
const LOGOUT_PENDING_KEY = "olentra_workspace_logout_pending_v1";
const SESSION_CHANNEL = "olentra-workspace-session";

let accessToken = null;
let context;
let refreshing = null;
let refreshAttempt = null;
let logoutPending = false;

export function workspaceAuthEndpoint() {
  const configured = process.env.NEXT_PUBLIC_INTERNSHIP_BACKEND_URL;
  const localHost = typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname) ? window.location.hostname : "localhost";
  return (configured || `http://${localHost}:3003`).replace(/\/$/, "");
}

// localStorage is shared by every tab; fall back to this tab's storage, then memory.
const storage = () => { try { return globalThis.localStorage || globalThis.sessionStorage || null; } catch { return null; } };
const randomId = () => globalThis.crypto.randomUUID().replaceAll("-", "");
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(value);
const apiError = (error, status) => Object.assign(new Error(error?.message || "The sign-in service is unavailable. Please try again."), { code: error?.code || (status ? "HTTP_" + status : "SERVICE_UNAVAILABLE") });
function readShared(key) { try { return storage()?.getItem(key) ?? null; } catch { return undefined; } }
function writeShared(key, value) { try { const store = storage(); if (!store) return; if (value == null) store.removeItem(key); else store.setItem(key, value); } catch {} }

function sessionContext() {
  if (context) return context;
  const stored = readShared(CONTEXT_KEY);
  if (validId(stored)) return (context = stored);
  // A tab signed in before sign-in was shared keeps its session: its own context becomes the browser's.
  let tabContext = null;
  try { tabContext = globalThis.sessionStorage?.getItem(CONTEXT_KEY) ?? null; } catch {}
  context = validId(tabContext) ? tabContext : randomId();
  writeShared(CONTEXT_KEY, context);
  return context;
}
// Shared too: after a lost refresh response, whichever tab renews next must
// repeat the same request so the server can hand back the same successor.
function currentRefreshAttempt() {
  const stored = readShared(REFRESH_ATTEMPT_KEY);
  const id = validId(stored) ? stored : stored === undefined && validId(refreshAttempt) ? refreshAttempt : randomId();
  refreshAttempt = id; writeShared(REFRESH_ATTEMPT_KEY, id);
  return id;
}
function clearRefreshAttempt() { refreshAttempt = null; writeShared(REFRESH_ATTEMPT_KEY, null); }
function hasPendingLogout() { return logoutPending || readShared(LOGOUT_PENDING_KEY) === "1"; }
function setPendingLogout(value) { logoutPending = value; writeShared(LOGOUT_PENDING_KEY, value ? "1" : null); }
/** Runs a step that uses or replaces the rotating refresh cookie while no other tab does. */
function withSessionLock(run) {
  try { const locks = globalThis.navigator?.locks; if (locks?.request) return locks.request("olentra-workspace-session", run); } catch {}
  return run();
}
// Messages reach every channel object, this tab's own included, so each carries its sender.
const TAB_ID = randomId();
function announceSession(kind) {
  try { const channel = new globalThis.BroadcastChannel(SESSION_CHANNEL); channel.postMessage({ kind, from: TAB_ID }); channel.close(); } catch { /* older browser: other tabs notice on their next request */ }
}
/** Calls listener(kind) when another workspace tab signs in or out. Returns an unsubscribe function. */
export function onWorkspaceSessionElsewhere(listener) {
  let channel;
  try { channel = new globalThis.BroadcastChannel(SESSION_CHANNEL); } catch { return () => {}; }
  channel.onmessage = event => { if (event?.data?.from !== TAB_ID) listener(event?.data?.kind); };
  return () => channel.close();
}

async function call(path, { method = "POST", body, refreshRequestId, bearer = true } = {}) {
  const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 15000);
  try {
    const response = await fetch(workspaceAuthEndpoint() + path, {
      method,
      credentials: "include",
      signal: abort.signal,
      headers: {
        "Content-Type": "application/json",
        "X-Intern-Context": sessionContext(),
        ...(refreshRequestId ? { "X-Intern-Refresh-Request": refreshRequestId } : {}),
        ...(bearer && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let result = null;
    try { result = await response.json(); } catch {}
    if (!response.ok || !result?.ok) throw apiError(result?.error, response.status);
    return result.data;
  } catch (error) {
    if (abort.signal.aborted) throw apiError({ code: "SERVICE_UNAVAILABLE", message: "The sign-in service is taking too long. Please retry." });
    if (error?.code) throw error;
    throw apiError({ code: "SERVICE_UNAVAILABLE", message: "The sign-in service is unreachable. Check your connection and retry." });
  } finally { clearTimeout(timer); }
}

export const workspaceAccessToken = () => accessToken;

export async function signInToWorkspace(email, password) {
  // A refresh rotates the cookie. Let it finish before login replaces it so a
  // delayed refresh response cannot overwrite the newly signed-in session.
  if (refreshing) { try { await refreshing; } catch {} }
  const data = await withSessionLock(async () => {
    // Finish any pending server-side sign-out before starting a new session.
    if (hasPendingLogout()) await logoutRequest();
    return call("/intern/auth/login", { body: { email, password }, bearer: false });
  });
  accessToken = data.token; clearRefreshAttempt(); setPendingLogout(false);
  announceSession("signed-in");
  return data.account;
}

/** Restores or renews the session. Resolves to the account, or null when signed out. */
export async function restoreWorkspaceSession() {
  if (hasPendingLogout()) return null;
  if (!refreshing) {
    // Another tab may have renewed while this one waited: read the attempt ID inside
    // the lock, and settle it before the next tab takes its turn.
    refreshing = withSessionLock(async () => {
      if (hasPendingLogout()) return null;
      try { const data = await call("/intern/auth/refresh", { refreshRequestId: currentRefreshAttempt(), bearer: false }); accessToken = data.token; clearRefreshAttempt(); return data.account; }
      catch (error) { if (error.code === "UNAUTHENTICATED") { accessToken = null; clearRefreshAttempt(); return null; } throw error; }
    }).finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function logoutRequest() {
  try { await call("/intern/auth/logout"); setPendingLogout(false); }
  finally { accessToken = null; clearRefreshAttempt(); }
}

export async function signOutOfWorkspace() {
  setPendingLogout(true);
  if (refreshing) { try { await refreshing; } catch {} }
  try { await withSessionLock(logoutRequest); }
  finally { announceSession("signed-out"); }
}

/** Drops the in-memory token without contacting the server (e.g. after revocation). */
// Only this tab's copy: the shared attempt ID may belong to another tab's renewal in flight.
export function forgetWorkspaceSession() { accessToken = null; refreshAttempt = null; }

export async function changeWorkspacePassword(currentPassword, newPassword) {
  if (!accessToken) await restoreWorkspaceSession();
  let data;
  try { data = await call("/intern/auth/change-password", { body: { currentPassword, newPassword } }); }
  catch (error) {
    if (error.code !== "UNAUTHENTICATED" || !await restoreWorkspaceSession()) throw error;
    data = await call("/intern/auth/change-password", { body: { currentPassword, newPassword } });
  }
  forgetWorkspaceSession();
  return data;
}

export const requestWorkspacePasswordReset = email => call("/intern/auth/request-password-reset", { body: { email, app: "workspace" }, bearer: false });
export const resetWorkspacePassword = (token, password) => call("/intern/auth/reset-password", { body: { token, password }, bearer: false });

/** Calls an admin-app API with the staff access token, renewing it once on 401. */
export async function withWorkspaceToken(request) {
  if (!accessToken) await restoreWorkspaceSession();
  let response = await request(accessToken);
  if (response.status === 401 && await restoreWorkspaceSession()) response = await request(accessToken);
  return response;
}
