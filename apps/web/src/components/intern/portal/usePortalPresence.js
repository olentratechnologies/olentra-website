"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useInternship } from "@/components/intern/InternshipProvider";
import { PRESENCE_CHECK_MS, PRESENCE_INPUT_EVENTS, createPresenceReporter } from "@/lib/intern/activity.mjs";

/**
 * Tells the internship service whether this portal tab is active or idle and which portal page it
 * shows (see the activity notice). Only that is sent: input events are listened to passively to
 * notice idleness, and nothing about them leaves the browser.
 */
export default function usePortalPresence() {
  const { account, presence } = useInternship();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  const reporterRef = useRef(null);
  pathRef.current = pathname;
  const isIntern = account?.role === "intern";
  const accountId = account?.id;
  useEffect(() => {
    if (!isIntern || !presence || typeof document === "undefined") return undefined;
    const reporter = createPresenceReporter({ send: frame => presence.report(frame) });
    reporterRef.current = reporter;
    const onInput = () => reporter.input();
    const onVisibility = () => reporter.setVisible(document.visibilityState !== "hidden");
    for (const type of PRESENCE_INPUT_EVENTS) window.addEventListener(type, onInput, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisibility);
    reporter.setVisible(document.visibilityState !== "hidden");
    reporter.setPath(pathRef.current);
    const timer = setInterval(() => reporter.tick(), PRESENCE_CHECK_MS);
    return () => {
      clearInterval(timer);
      for (const type of PRESENCE_INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      reporter.stop();
      if (reporterRef.current === reporter) reporterRef.current = null;
      presence.report(null);
    };
  }, [isIntern, accountId, presence]);
  useEffect(() => {
    reporterRef.current?.setPath(pathname);
  }, [pathname]);
}
