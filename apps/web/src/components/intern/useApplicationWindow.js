"use client";

import { useEffect, useState } from "react";
import { isApplicationWindowOpen, nextApplicationWindowChange } from "@/lib/intern/application-deadline.mjs";

const MAX_TIMEOUT = 2 ** 31 - 1;
const FRESH_FOR_MS = 60_000;

/** The internship service's public base URL (the same one the careers page talks to). */
export function internshipBackendUrl() {
  const configured = process.env.NEXT_PUBLIC_INTERNSHIP_BACKEND_URL || process.env.NEXT_PUBLIC_INTERN_BACKEND_URL;
  const host = typeof window !== "undefined" && ["localhost", "127.0.0.1"].includes(window.location.hostname) ? window.location.hostname : "localhost";
  return (configured || `http://${host}:3003`).replace(/\/$/, "");
}

// One request shared by the navbar, the careers page dock and the sign-in page, kept for a minute.
let cached = null;
export function loadApplicationWindow() {
  if (cached && Date.now() - cached.at < FRESH_FOR_MS) return cached.promise;
  const promise = fetch(`${internshipBackendUrl()}/intern/public/window`, { credentials: "omit" })
    .then((response) => (response.ok ? response.json() : null))
    .then((body) => (body?.ok ? body.data : null))
    .catch(() => null)
    .then((data) => { if (!data && cached?.promise === promise) cached = null; return data; });
  cached = { at: Date.now(), promise };
  return promise;
}

/**
 * Whether internship applications are open right now: "loading", "open", "closed", or
 * "unknown" when the internship service couldn't be reached. Switches to "closed" by
 * itself when a track opens or closes while the page is open. Pass `enabled: false` to skip
 * the request on pages that don't need it.
 */
export function useApplicationWindow(enabled = true) {
  const [state, setState] = useState({ status: "loading", window: null });
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    void loadApplicationWindow().then((data) => { if (live) setState(data ? { status: "ready", window: data } : { status: "unknown", window: null }); });
    return () => { live = false; };
  }, [enabled]);
  // A track opening or closing by itself (or the program deadline) flips the answer without a reload.
  const deadline = nextApplicationWindowChange(state.window);
  useEffect(() => {
    if (deadline === null) return undefined;
    const left = deadline - Date.now();
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setTick((tick) => tick + 1), Math.min(left + 50, MAX_TIMEOUT));
    return () => clearTimeout(timer);
  }, [deadline]);
  if (state.status !== "ready") return state.status;
  return isApplicationWindowOpen(state.window, Date.now()) ? "open" : "closed";
}

/**
 * Whether to show an "Apply Now" shortcut: hidden while applications are closed, and while
 * that's still loading so a closed page doesn't flash one. A personal ?invite= link skips
 * the deadline, so it keeps the shortcut; if the service can't be reached it stays as before.
 */
export function showsApplyShortcut(windowStatus, { invite = false } = {}) {
  return invite || windowStatus === "open" || windowStatus === "unknown";
}

/** True on a page opened from a personal application link (?invite=…). */
export function useInviteLink(pathname) {
  const [invite, setInvite] = useState(false);
  useEffect(() => {
    try { setInvite(new URLSearchParams(window.location.search).has("invite")); } catch { setInvite(false); }
  }, [pathname]);
  return invite;
}
