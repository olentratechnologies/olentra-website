"use client";

import { useEffect, useState } from "react";
import { internEndpoint } from "@/lib/intern-client.mjs";
import { fetchRoleCatalog } from "@/lib/intern/roles.mjs";

/**
 * The published roles. The server can pass them in (`initial`), so cards are in the first HTML;
 * otherwise they are read once per page view. Null until (and unless) they arrive.
 */
export default function useRoleCatalog(initial = null) {
  const [catalog, setCatalog] = useState(initial);
  useEffect(() => {
    if (initial) return undefined;
    const controller = new AbortController();
    void fetchRoleCatalog(internEndpoint(), { signal: controller.signal }).then((data) => {
      if (data && !controller.signal.aborted) setCatalog(data);
    });
    return () => controller.abort();
  }, [initial]);
  return catalog;
}
