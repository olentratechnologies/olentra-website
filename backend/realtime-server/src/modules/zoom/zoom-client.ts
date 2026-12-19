import { readSecretKey } from "../../shared/secret-box";

/**
 * Zoom REST client for a Server-to-Server OAuth app. Tokens are cached until a minute before they
 * expire and only one token request runs at a time. 401 refreshes the token once; 429 and 5xx are
 * retried with backoff. Tokens, secrets and join links are never put into error messages.
 *
 * Off unless ZOOM_ENABLED is on and ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET are set.
 */
export type ZoomConfig = {
  accountId: string; clientId: string; clientSecret: string;
  /** Verifies webhook requests (ZOOM_WEBHOOK_SECRET_TOKEN); null until set. */
  webhookSecret: string | null;
  /** 32-byte key that encrypts personal join links at rest (ATTENDANCE_LINK_KEY); null until set. */
  linkKey: Buffer | null;
  apiUrl: string; oauthUrl: string;
};
export type ZoomFetch = (url: string, init: RequestInit) => Promise<Response>;

const ON = /^(1|true|yes|on)$/i;
export function readZoomConfig(env: NodeJS.ProcessEnv = process.env): ZoomConfig | null {
  if (!ON.test(env.ZOOM_ENABLED?.trim() || "")) return null;
  const accountId = env.ZOOM_ACCOUNT_ID?.trim(), clientId = env.ZOOM_CLIENT_ID?.trim(), clientSecret = env.ZOOM_CLIENT_SECRET?.trim();
  if (!accountId || !clientId || !clientSecret) return null;
  return {
    accountId, clientId, clientSecret,
    webhookSecret: env.ZOOM_WEBHOOK_SECRET_TOKEN?.trim() || null,
    linkKey: readSecretKey(env.ATTENDANCE_LINK_KEY),
    apiUrl: (env.ZOOM_API_URL?.trim() || "https://api.zoom.us/v2").replace(/\/+$/, ""),
    oauthUrl: env.ZOOM_OAUTH_URL?.trim() || "https://zoom.us/oauth/token",
  };
}

export class ZoomError extends Error {
  constructor(message: string, readonly status: number, readonly code: number | null = null) { super(message); this.name = "ZoomError"; }
}

/** Zoom has no such meeting (deleted), or it isn't running. */
export const meetingGone = (error: unknown) => error instanceof ZoomError && (error.status === 404 || error.code === 3001);

/** Meeting UUIDs that start with "/" or contain "//" must be URL-encoded twice. */
export function encodeMeetingUuid(uuid: string) {
  const once = encodeURIComponent(uuid);
  return uuid.startsWith("/") || uuid.includes("//") ? encodeURIComponent(once) : once;
}

export type ZoomMeeting = {
  id: number; uuid?: string; host_email?: string; topic?: string;
  /** The host's link to start the meeting (valid about two hours); never store it. */
  start_url?: string; join_url?: string; type?: number; start_time?: string; duration?: number; timezone?: string;
  recurrence?: { type?: number; repeat_interval?: number; weekly_days?: string; end_date_time?: string };
  settings?: { approval_type?: number; registration_type?: number; meeting_authentication?: boolean; waiting_room?: boolean; alternative_hosts?: string };
  occurrences?: { occurrence_id: string; start_time: string; duration: number; status: string }[];
};
export type ZoomRegistrant = { id: string; email: string; first_name?: string; last_name?: string; status?: string; join_url?: string; create_time?: string };
export type ZoomParticipant = {
  id?: string; user_id?: string; participant_user_id?: string; registrant_id?: string; name?: string; user_name?: string;
  user_email?: string; join_time?: string; leave_time?: string; duration?: number; status?: string; failover?: boolean;
};

const MAX_RETRIES = 3;

export function createZoomClient(config: ZoomConfig, { fetcher = fetch as ZoomFetch, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)), now = () => Date.now() }: { fetcher?: ZoomFetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}) {
  let token: { value: string; expiresAt: number } | null = null;
  let fetching: Promise<string> | null = null;

  async function send(url: string, init: RequestInit, action: string) {
    try {
      return await fetcher(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new ZoomError(`${action} failed: Zoom couldn't be reached (${(error as Error).name === "TimeoutError" ? "timed out" : (error as Error).message || "network error"}).`, 0);
    }
  }
  async function failure(response: Response, action: string): Promise<never> {
    const body = await response.json().catch(() => null) as { message?: unknown; code?: unknown; reason?: unknown } | null;
    const detail = typeof body?.message === "string" ? body.message : typeof body?.reason === "string" ? body.reason : "";
    const hint = response.status === 401 ? " Check ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID and ZOOM_CLIENT_SECRET." : response.status === 403 || (typeof body?.code === "number" && body.code === 4711) ? " The Zoom app may be missing a scope." : "";
    throw new ZoomError(`${action} failed (${response.status}${detail ? `: ${detail}` : ""}).${hint}`, response.status, typeof body?.code === "number" ? body.code : null);
  }

  /** A cached access token; concurrent callers share one request. */
  function accessToken(force = false): Promise<string> {
    if (!force && token && token.expiresAt - 60_000 > now()) return Promise.resolve(token.value);
    fetching ??= (async () => {
      const action = "Getting a Zoom access token";
      const url = `${config.oauthUrl}?grant_type=account_credentials&account_id=${encodeURIComponent(config.accountId)}`;
      const response = await send(url, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`, Accept: "application/json" } }, action);
      if (!response.ok) await failure(response, action);
      const body = await response.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
      if (typeof body?.access_token !== "string" || !body.access_token) throw new ZoomError(`${action} failed: no token in Zoom's reply.`, response.status);
      const seconds = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
      token = { value: body.access_token, expiresAt: now() + seconds * 1000 };
      return token.value;
    })().finally(() => { fetching = null; });
    return fetching;
  }

  /** Waits before a retry: Retry-After when Zoom gives a short one, else 1s, 2s, 4s. */
  function backoff(response: Response, attempt: number) {
    const header = Number(response.headers.get("retry-after"));
    return Number.isFinite(header) && header > 0 && header <= 30 ? header * 1000 : 1000 * 2 ** attempt;
  }

  /** `once`: a server error isn't retried, because the first try may have worked (creating a meeting twice). */
  async function request<T>(method: string, path: string, action: string, { query, body, once = false }: { query?: Record<string, string | number | undefined>; body?: unknown; once?: boolean } = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query || {})) if (value !== undefined && value !== "") search.set(key, String(value));
    const url = `${config.apiUrl}${path}${search.size ? `?${search}` : ""}`;
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const bearer = await accessToken();
      const response = await send(url, { method, headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, action);
      if (response.status === 401 && !refreshed) { refreshed = true; token = null; continue; }
      if ((response.status === 429 || (response.status >= 500 && !once)) && attempt < MAX_RETRIES) { await sleep(backoff(response, attempt)); continue; }
      if (!response.ok) await failure(response, action);
      if (response.status === 204) return undefined as T;
      return await response.json().catch(() => ({})) as T;
    }
  }

  /** Follows next_page_token until every page is read (bounded). */
  async function paged<T>(path: string, key: string, action: string, query: Record<string, string | number | undefined> = {}) {
    const rows: T[] = [];
    let next = "";
    for (let page = 0; page < 100; page++) {
      const reply = await request<Record<string, unknown>>("GET", path, action, { query: { page_size: 300, ...query, next_page_token: next || undefined } });
      rows.push(...((reply[key] as T[]) || []));
      next = typeof reply.next_page_token === "string" ? reply.next_page_token : "";
      if (!next) break;
    }
    return rows;
  }

  const meetingPath = (meetingId: string) => `/meetings/${encodeURIComponent(meetingId)}`;
  return {
    /** For tests and the setup page: whether a token can be obtained. */
    checkCredentials: async () => { await accessToken(true); return true; },
    getMeeting: (meetingId: string) => request<ZoomMeeting>("GET", meetingPath(meetingId), "Reading the Zoom meeting", { query: { show_previous_occurrences: "false" } }),
    /** Creates a meeting hosted by this person (their Zoom email). Needs meeting:write:meeting:admin. */
    createMeeting: (hostEmail: string, meeting: Record<string, unknown>) => request<ZoomMeeting>("POST", `/users/${encodeURIComponent(hostEmail)}/meetings`, "Creating the Zoom meeting", { body: meeting, once: true }),
    /** Deletes a meeting and every date of it; one that's already gone counts as deleted. Needs meeting:delete:meeting:admin. */
    deleteMeeting: async (meetingId: string) => {
      try { await request<void>("DELETE", meetingPath(meetingId), "Deleting the Zoom meeting", { query: { schedule_for_reminder: "false" } }); }
      catch (error) { if (!meetingGone(error)) throw error; }
    },
    /** Closes a meeting that's running; the recurring meeting itself stays. Needs meeting:update:status:admin. */
    endMeeting: async (meetingId: string) => {
      try { await request<void>("PUT", `${meetingPath(meetingId)}/status`, "Closing the Zoom meeting", { body: { action: "end" } }); }
      catch (error) { if (!meetingGone(error)) throw error; }
    },
    updateMeeting: (meetingId: string, patch: Record<string, unknown>) => request<void>("PATCH", meetingPath(meetingId), "Updating the Zoom meeting", { body: patch }),
    /** With occurrence IDs (meetings set to "register once and choose occurrences"), only those dates. */
    addRegistrant: (meetingId: string, person: { email: string; first_name: string; last_name?: string }, occurrenceIds?: string[]) =>
      request<{ registrant_id: string; join_url: string; id?: number; occurrences?: { occurrence_id: string; start_time: string }[] }>("POST", `${meetingPath(meetingId)}/registrants`, "Registering for the Zoom meeting", { body: person, query: { occurrence_ids: occurrenceIds?.length ? occurrenceIds.join(",") : undefined } }),
    /**
     * Removes a registration (its join link stops working). On a meeting where registrants choose
     * dates, Zoom removes it date by date, so pass the occurrence IDs it was registered for.
     * Already gone (404, or Zoom's "registrant not found", code 3000) counts as removed.
     */
    deleteRegistrant: async (meetingId: string, registrantId: string, occurrenceIds: string[] = []) => {
      const gone = (error: unknown) => error instanceof ZoomError && (error.status === 404 || (error.status === 400 && error.code === 3000));
      for (const occurrence of occurrenceIds.length ? occurrenceIds : [undefined]) {
        try { await request<void>("DELETE", `${meetingPath(meetingId)}/registrants/${encodeURIComponent(registrantId)}`, "Removing a Zoom registration", { query: { occurrence_id: occurrence } }); }
        catch (error) { if (!gone(error)) throw error; }
      }
    },
    listRegistrants: (meetingId: string, status: "approved" | "pending" | "denied" = "approved") =>
      paged<ZoomRegistrant>(`${meetingPath(meetingId)}/registrants`, "registrants", "Listing Zoom registrants", { status }),
    listPastInstances: async (meetingId: string) => ((await request<{ meetings?: { uuid: string; start_time: string }[] }>("GET", `/past_meetings/${encodeURIComponent(meetingId)}/instances`, "Listing past Zoom meetings")).meetings || []),
    listPastParticipants: (uuid: string) => paged<ZoomParticipant>(`/past_meetings/${encodeMeetingUuid(uuid)}/participants`, "participants", "Listing Zoom meeting participants", { include_fields: "registrant_id" }),
    reportParticipants: (uuid: string) => paged<ZoomParticipant>(`/report/meetings/${encodeMeetingUuid(uuid)}/participants`, "participants", "Reading the Zoom participant report", { include_fields: "registrant_id" }),
  };
}
export type ZoomClient = ReturnType<typeof createZoomClient>;
