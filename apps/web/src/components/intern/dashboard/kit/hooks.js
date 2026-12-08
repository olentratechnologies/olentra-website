"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

/** The current time, refreshed every `interval` ms (for "5 min ago" labels that stay true). */
export function useNow(interval = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);
  return now;
}

/** True when the viewer asked their system for less motion. */
export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return undefined;
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

/**
 * A value kept in localStorage under `key` (JSON). Starts at `initial` and reads the saved value
 * after mounting, so the first render matches the server. Storage errors are ignored.
 */
export function useStoredState(key, initial) {
  const [value, setValue] = useState(initial);
  const loaded = useRef(false);
  useEffect(() => {
    loaded.current = false;
    if (!key) return;
    try {
      const saved = localStorage.getItem(key);
      if (saved != null) setValue(JSON.parse(saved));
    } catch { /* storage unavailable or corrupt: keep the default */ }
    loaded.current = true;
  }, [key]);
  const update = useCallback((next) => {
    setValue((previous) => {
      const resolved = typeof next === "function" ? next(previous) : next;
      try { if (key) localStorage.setItem(key, JSON.stringify(resolved)); } catch { /* storage full or blocked */ }
      return resolved;
    });
  }, [key]);
  return [value, update];
}

/**
 * One address-bar parameter as state (?name=value), so refreshes and shared links keep a view.
 * Reads the first value through useSearchParams (the route needs a Suspense boundary) and writes with
 * replaceState(null, …) so Next's router sees the change. `fallback` is left out of the address.
 */
export function useUrlParam(name, fallback = "", max = 120) {
  const searchParams = useSearchParams();
  const [value, setValue] = useState(() => (searchParams.get(name) || "").slice(0, max) || fallback);
  const update = useCallback((next) => {
    const resolved = next || fallback;
    setValue(resolved);
    const params = new URLSearchParams(window.location.search);
    if (resolved && resolved !== fallback) params.set(name, resolved); else params.delete(name);
    const text = params.toString(), url = `${window.location.pathname}${text ? `?${text}` : ""}`;
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", url);
  }, [name, fallback]);
  return [value, update];
}

/** Counts up to `value` over `duration` ms (from the previous value), unless motion is reduced. */
export function useCountUp(value, duration = 700) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(reduced ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    const target = Number(value) || 0;
    if (reduced || typeof requestAnimationFrame === "undefined") { setShown(target); from.current = target; return undefined; }
    const start = performance.now(), origin = from.current;
    let frame;
    const step = (time) => {
      const progress = Math.min(1, (time - start) / duration);
      const eased = 1 - (1 - progress) ** 3;
      setShown(Math.round(origin + (target - origin) * eased));
      if (progress < 1) frame = requestAnimationFrame(step);
      else from.current = target;
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); from.current = target; };
  }, [value, duration, reduced]);
  return shown;
}

const typing = (target) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.closest?.("[role='textbox'],[role='combobox']"));

/**
 * Single-key and two-key ("g a") shortcuts for a page. `bindings` maps a key or "prefix key" to a
 * handler. Shortcuts are ignored while typing, with Ctrl/⌘/Alt held, or while a dialog is open
 * (except the ones listed in `inDialogs`).
 */
export function useHotkeys(bindings, { enabled = true, inDialogs = NO_KEYS } = {}) {
  const ref = useRef(bindings);
  ref.current = bindings;
  const dialogKeys = inDialogs.join("|");
  useEffect(() => {
    const inDialogs = dialogKeys ? dialogKeys.split("|") : NO_KEYS;
    if (!enabled) return undefined;
    let prefix = null, timer = null;
    const onKey = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const shortcuts = ref.current;
      const dialogOpen = Boolean(document.querySelector("[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']"));
      const run = (combo) => {
        if (!shortcuts[combo] || (dialogOpen && !inDialogs.includes(combo))) return false;
        event.preventDefault();
        shortcuts[combo](event);
        return true;
      };
      if (prefix) {
        const combo = `${prefix} ${key}`;
        prefix = null; clearTimeout(timer);
        if (run(combo)) return;
      }
      if (Object.keys(shortcuts).some((combo) => combo.startsWith(`${key} `))) {
        prefix = key;
        clearTimeout(timer);
        timer = setTimeout(() => { prefix = null; }, 1200);
        return;
      }
      // Some layouts and tools report Shift + "/" rather than "?".
      run(event.key === "?" || (event.key === "/" && event.shiftKey) ? "?" : key);
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); clearTimeout(timer); };
  }, [enabled, dialogKeys]);
}
const NO_KEYS = [];
