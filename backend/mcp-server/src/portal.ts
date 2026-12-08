/** Calls the internship portal's private agent API with the caller's own program key. */

export class PortalError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) { super(message); }
}

export type Query = Record<string, string | number | string[] | undefined | null>;
export type Portal = {
  get: (path: string, query?: Query) => Promise<unknown>;
  post: (path: string, body?: unknown) => Promise<unknown>;
};

export function createPortalClient({ baseUrl, timeoutMs, fetch: fetcher = fetch }: { baseUrl: string; timeoutMs: number; fetch?: typeof fetch }) {
  /** A client bound to one program key, for one MCP request. */
  return function forKey(bearer: string): Portal {
    async function request(method: "GET" | "POST", path: string, query?: Query, body?: unknown) {
      const url = new URL(`${baseUrl}/agent/v1${path}`);
      for (const [name, value] of Object.entries(query || {})) {
        if (value === undefined || value === null || value === "") continue;
        const text = Array.isArray(value) ? value.join(",") : String(value);
        if (text) url.searchParams.set(name, text);
      }
      let response: Response;
      try {
        response = await fetcher(url, {
          method,
          headers: { authorization: `Bearer ${bearer}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new PortalError("PORTAL_UNAVAILABLE", "The internship portal didn't answer. Try again in a minute.", 503);
      }
      let payload: any = null;
      try { payload = await response.json(); } catch { /* not JSON */ }
      if (!response.ok || !payload?.ok) {
        const error = payload?.error;
        throw new PortalError(String(error?.code || "PORTAL_ERROR"), String(error?.message || `The internship portal answered ${response.status}.`), response.status);
      }
      return payload.data;
    }
    return {
      get: (path, query) => request("GET", path, query),
      post: (path, body) => request("POST", path, undefined, body),
    };
  };
}
export type PortalClient = ReturnType<typeof createPortalClient>;

/** Whether the portal's agent API is up: an unauthenticated call should answer 401, not fail. */
export async function portalReachable(baseUrl: string, timeoutMs = 2000, fetcher: typeof fetch = fetch) {
  try {
    const response = await fetcher(`${baseUrl}/agent/v1/context`, { signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    return response.status === 401;
  } catch { return false; }
}
