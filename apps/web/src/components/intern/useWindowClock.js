"use client";

import { useEffect, useState } from "react";

const MAX_TIMEOUT = 2 ** 31 - 1;

/**
 * Re-renders once at `nextChange` (epoch ms), when a track opens or closes by itself, and
 * returns the current time. One timer, not a per-second tick, so big pages stay quiet.
 */
export default function useWindowClock(nextChange) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (nextChange === null || nextChange === undefined) return undefined;
    const left = nextChange - Date.now();
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(left + 50, MAX_TIMEOUT));
    return () => clearTimeout(timer);
  }, [nextChange]);
  return Date.now();
}
