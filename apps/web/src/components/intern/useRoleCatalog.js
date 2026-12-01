"use client";

import { useEffect, useState } from "react";
import { internEndpoint } from "@/lib/intern-client.mjs";
import { fetchRoleCatalog } from "@/lib/intern/roles.mjs";

/** The published internship roles, read once per page view. Null until (and unless) they arrive. */
export default function useRoleCatalog() {
  const [catalog, setCatalog] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchRoleCatalog(internEndpoint(), { signal: controller.signal }).then((data) => {
      if (data && !controller.signal.aborted) setCatalog(data);
    });
    return () => controller.abort();
  }, []);
  return catalog;
}
