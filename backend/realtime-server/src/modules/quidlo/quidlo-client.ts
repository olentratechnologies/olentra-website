/**
 * Minimal client for Quidlo Timesheets, where interns log their hours. It only
 * manages workspace membership: list people, invite, resend an invitation and
 * remove someone. The endpoints are the ones Quidlo's own web app calls.
 *
 * Quidlo's API accepts only a signed-in session (its API keys are refused), so the
 * client signs in as a dedicated Quidlo administrator, keeps the session token in
 * memory and signs in again when Quidlo says the session has expired.
 */
export type QuidloConfig = {
  /** A Quidlo account with a password and the Administrator role in the workspace. */
  email: string;
  password: string;
  /** Workspace code from the Quidlo URL, e.g. "olentra-technologies". */
  workspace: string;
  apiUrl: string;
  /** Quidlo project IDs new interns are added to; empty adds them to none. */
  projectIds: number[];
};

export type QuidloFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** One person in the Quidlo workspace. `status` is "invited" until they accept, then "approved". */
export type QuidloUser = {
  id: number;
  email: string;
  name: string;
  role: string;
  status: string;
};

export const DEFAULT_QUIDLO_API_URL = "https://timesheets-api.quidlo.com/api";
export const DEFAULT_QUIDLO_WORKSPACE = "olentra-technologies";
/** Sent with each sign-in, as Quidlo's web app does; it sets the service account's timezone. */
const SIGN_IN_TIMEZONE = "Asia/Kolkata";
const CREDENTIALS_HINT = " Check QUIDLO_EMAIL and QUIDLO_PASSWORD.";

export function readQuidloConfig(env: NodeJS.ProcessEnv = process.env): QuidloConfig | null {
  const email = env.QUIDLO_EMAIL?.trim(), password = env.QUIDLO_PASSWORD;
  if (!email || !password) return null;
  const workspace = env.QUIDLO_WORKSPACE?.trim() || DEFAULT_QUIDLO_WORKSPACE;
  const apiUrl = (env.QUIDLO_API_URL?.trim() || DEFAULT_QUIDLO_API_URL).replace(/\/+$/, "");
  const projectIds = (env.QUIDLO_PROJECT_IDS || "").split(",").map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0);
  return { email, password, workspace, apiUrl, projectIds };
}

export class QuidloError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "QuidloError"; }
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

async function send(fetcher: QuidloFetch, url: string, action: string, init: RequestInit) {
  try {
    return await fetcher(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new QuidloError(`${action} failed: Quidlo couldn't be reached (${(error as Error).message || error})`, 0);
  }
}
async function failure(response: Response, action: string): Promise<never> {
  // Quidlo answers some refusals with a JSON `null` body.
  const body = await response.json().catch(() => null) as { message?: unknown } | null;
  const detail = typeof body?.message === "string" && body.message ? `: ${body.message}` : "";
  const hint = response.status === 401 || response.status === 403 ? CREDENTIALS_HINT : "";
  throw new QuidloError(`${action} failed (${response.status}${detail}).${hint}`, response.status);
}

export function createQuidloClient(config: QuidloConfig, fetcher: QuidloFetch = fetch) {
  const base = `${config.apiUrl}/v1/${encodeURIComponent(config.workspace)}`;
  let token: string | null = null;
  let signingIn: Promise<string> | null = null;

  /** One sign-in at a time; concurrent callers share it. */
  function signIn() {
    signingIn ??= (async () => {
      const action = "Signing in to Quidlo";
      const response = await send(fetcher, `${config.apiUrl}/v1/session/creation-with-email-password`, action, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ email: config.email, password: config.password, timezone: SIGN_IN_TIMEZONE }),
      });
      if (!response.ok) await failure(response, action);
      const session = await response.json().catch(() => null) as { token?: unknown } | null;
      if (typeof session?.token !== "string" || !session.token) throw new QuidloError(`${action} failed: no session in the reply.${CREDENTIALS_HINT}`, response.status);
      token = session.token;
      return token;
    })().finally(() => { signingIn = null; });
    return signingIn;
  }

  async function call(path: string, action: string, init: RequestInit = {}) {
    const request = (session: string) => send(fetcher, `${base}${path}`, action, {
      ...init,
      headers: { Accept: "application/json", Authorization: `Bearer ${session}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    const reused = token;
    let response = await request(reused ?? await signIn());
    // A remembered session can expire: sign in again once and retry.
    if (response.status === 401 && reused) {
      if (token === reused) token = null;
      response = await request(token ?? await signIn());
    }
    if (!response.ok) await failure(response, action);
    return response;
  }

  /** Everyone in the workspace, including people who haven't accepted their invitation yet. */
  async function listUsers(): Promise<QuidloUser[]> {
    const response = await call("/administrable-users?limit=0", "Listing Quidlo users");
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new QuidloError("Listing Quidlo users failed: unexpected reply.", response.status);
    return rows.filter(row => Number.isInteger(row?.id) && typeof row?.email === "string").map(row => ({
      id: row.id,
      email: row.email.trim().toLowerCase(),
      name: `${text(row.firstName)} ${text(row.lastName)}`.trim(),
      role: text(row.organizationRole),
      status: text(row.status),
    }));
  }

  /** Sends Quidlo's own invitation email to each address. Returns the new user ID for each address Quidlo accepted. */
  async function invite(emails: string[], projectIds: number[] = config.projectIds) {
    if (!emails.length) return [] as { email: string; userId: number | null; ok: boolean }[];
    const response = await call("/invited-users", "Inviting to Quidlo", { method: "POST", body: JSON.stringify({ emails, projects: projectIds }) });
    const rows = await response.json().catch(() => []);
    const byEmail = new Map((Array.isArray(rows) ? rows : []).map((row: any) => [text(row?.email).trim().toLowerCase(), row]));
    return emails.map(email => {
      const row: any = byEmail.get(email.toLowerCase());
      return { email, userId: Number.isInteger(row?.userId) ? row.userId as number : null, ok: row?.status === "ok" };
    });
  }

  async function resend(userId: number) {
    await call(`/invited-users/${userId}/resend-invitation-action`, "Resending the Quidlo invitation", { method: "POST" });
  }

  /** Removes the person from the workspace. Quidlo keeps the hours they already logged. */
  async function remove(userId: number) {
    await call(`/administrable-users/${userId}`, "Removing from Quidlo", { method: "DELETE" });
  }

  return { workspace: config.workspace, listUsers, invite, resend, remove };
}
export type QuidloClient = ReturnType<typeof createQuidloClient>;
