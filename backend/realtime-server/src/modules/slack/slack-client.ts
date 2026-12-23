/**
 * Slack Web API client for one workspace, using an internal Slack app's bot token (xoxb-…).
 * Slack answers most errors with HTTP 200 and `{ ok: false, error }`; those become a SlackError
 * carrying Slack's error code. 429 waits for Retry-After (when it is 30 s or less); 5xx and network
 * failures are retried with backoff. The token is never put into error messages.
 *
 * Off unless SLACK_ENABLED is on and SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET are set.
 */
export type SlackConfig = {
  botToken: string;
  /** Verifies event requests from Slack (Basic Information → Signing Secret). */
  signingSecret: string;
  /** When set, a token or event from any other workspace is refused (SLACK_TEAM_ID, e.g. T012AB3CD). */
  teamId: string | null;
  apiUrl: string;
};
export type SlackFetch = (url: string, init: RequestInit) => Promise<Response>;

const ON = /^(1|true|yes|on)$/i;
export function readSlackConfig(env: NodeJS.ProcessEnv = process.env): SlackConfig | null {
  if (!ON.test(env.SLACK_ENABLED?.trim() || "")) return null;
  const botToken = env.SLACK_BOT_TOKEN?.trim() || "", signingSecret = env.SLACK_SIGNING_SECRET?.trim() || "";
  if (!botToken.startsWith("xoxb-") || !signingSecret) return null;
  return {
    botToken, signingSecret,
    teamId: env.SLACK_TEAM_ID?.trim() || null,
    apiUrl: (env.SLACK_API_URL?.trim() || "https://slack.com/api").replace(/\/+$/, ""),
  };
}

/**
 * Bot scopes the portal asks for (docs/slack-integration.md has the full app manifest). Phase 1 reads
 * people (users:read, users:read.email); the rest are for channels, user groups and messages.
 */
export const SLACK_SCOPES = [
  "users:read", "users:read.email",
  "channels:read", "channels:join", "channels:manage", "groups:read", "groups:write",
  "usergroups:read", "usergroups:write",
  "chat:write", "im:write",
] as const;
/** The token itself is no good: wrong, revoked, or the app was uninstalled. */
export const TOKEN_ERRORS = new Set(["not_authed", "invalid_auth", "account_inactive", "token_revoked", "token_expired", "no_permission", "team_access_not_granted", "ekm_access_denied"]);
/** User groups need a paid Slack plan. */
export const PLAN_ERRORS = new Set(["paid_teams_only", "plan_upgrade_required", "paid_only", "not_paid"]);

export class SlackError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly needed: string | null = null) { super(message); this.name = "SlackError"; }
}

/** The fields the portal keeps about a Slack member. */
export type SlackMember = {
  id: string; name: string; realName: string; displayName: string;
  /** Lower case; null without the users:read.email scope. */
  email: string | null;
  deleted: boolean; bot: boolean; guest: boolean; owner: boolean; admin: boolean;
  /** Slack's own last-changed time (Unix seconds), to ignore older copies of a profile. */
  updated: number;
};

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
/** Normalises a Slack user object (users.list, team_join, user_change); null when it isn't one. */
export function slackMember(user: any): SlackMember | null {
  if (!user || typeof user.id !== "string" || !/^[UW][A-Z0-9]{2,}$/.test(user.id)) return null;
  const profile = user.profile && typeof user.profile === "object" ? user.profile : {};
  const email = str(profile.email).toLowerCase();
  return {
    id: user.id,
    name: str(user.name),
    realName: str(profile.real_name) || str(user.real_name),
    displayName: str(profile.display_name),
    email: email.includes("@") ? email : null,
    deleted: user.deleted === true,
    bot: user.is_bot === true || user.is_app_user === true || user.id === "USLACKBOT",
    guest: user.is_restricted === true || user.is_ultra_restricted === true,
    owner: user.is_owner === true || user.is_primary_owner === true,
    admin: user.is_admin === true,
    updated: typeof user.updated === "number" && Number.isFinite(user.updated) ? user.updated : 0,
  };
}
/** The name people know someone by in Slack. */
export const memberName = (member: Pick<SlackMember, "displayName" | "realName" | "name">) => member.displayName || member.realName || member.name;

/** A channel the app can see: every public channel, and private ones the app has been invited to. */
export type SlackChannel = { id: string; name: string; isPrivate: boolean; isArchived: boolean; isGeneral: boolean; botIsMember: boolean; memberCount: number | null };
export function slackChannel(raw: any): SlackChannel | null {
  if (!raw || typeof raw.id !== "string" || !/^[CG][A-Z0-9]{2,}$/.test(raw.id)) return null;
  return {
    id: raw.id, name: str(raw.name), isPrivate: raw.is_private === true, isArchived: raw.is_archived === true, isGeneral: raw.is_general === true,
    botIsMember: raw.is_member === true, memberCount: typeof raw.num_members === "number" ? raw.num_members : null,
  };
}
/** A user group (an @handle that notifies everyone in it). Needs a paid Slack plan. */
export type SlackUserGroup = { id: string; handle: string; name: string; description: string; userIds: string[]; disabled: boolean };
export function slackUserGroup(raw: any): SlackUserGroup | null {
  if (!raw || typeof raw.id !== "string" || !/^S[A-Z0-9]{2,}$/.test(raw.id)) return null;
  return {
    id: raw.id, handle: str(raw.handle), name: str(raw.name), description: str(raw.description),
    userIds: Array.isArray(raw.users) ? raw.users.filter((user: unknown): user is string => typeof user === "string") : [],
    disabled: typeof raw.date_delete === "number" && raw.date_delete > 0,
  };
}

const MAX_RETRIES = 3;
const MAX_PAGES = 100;

export function createSlackClient(config: SlackConfig, { fetcher = fetch as SlackFetch, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) }: { fetcher?: SlackFetch; sleep?: (ms: number) => Promise<void> } = {}) {
  async function send(url: string, init: RequestInit, action: string) {
    try {
      return await fetcher(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      throw new SlackError(`${action} failed: Slack couldn't be reached (${(error as Error).name === "TimeoutError" ? "timed out" : (error as Error).message || "network error"}).`, "unreachable", 0);
    }
  }

  function failure(response: Response, body: any, action: string) {
    const code = typeof body?.error === "string" && body.error ? body.error : response.ok ? "unexpected_reply" : `http_${response.status}`;
    const needed = typeof body?.needed === "string" ? body.needed : null;
    const hint = TOKEN_ERRORS.has(code) ? " Check SLACK_BOT_TOKEN: the token may be wrong, or the Slack app was uninstalled."
      : code === "missing_scope" ? ` The Slack app needs the ${needed || "missing"} permission: add it under OAuth & Permissions and reinstall the app.`
      : code === "ratelimited" ? " Slack is limiting how often the app can call it; it will try again later."
      : "";
    return new SlackError(`${action} failed (${code}).${hint}`, code, response.status, needed);
  }

  /** Waits before a retry: Retry-After when Slack gives a short one, else 1s, 2s, 4s. */
  function backoff(response: Response | null, attempt: number) {
    const header = Number(response?.headers.get("retry-after"));
    return Number.isFinite(header) && header > 0 && header <= 30 ? header * 1000 : 1000 * 2 ** attempt;
  }

  /** Every method accepts a form-encoded POST; values are sent as strings (lists comma-separated). */
  async function call(method: string, action: string, params: Record<string, string | number | boolean | undefined> = {}) {
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") form.set(key, String(value));
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await send(`${config.apiUrl}/${method}`, { method: "POST", headers: { Authorization: `Bearer ${config.botToken}`, "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() }, action);
      } catch (error) {
        if (attempt < MAX_RETRIES) { await sleep(backoff(null, attempt)); continue; }
        throw error;
      }
      if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRIES) { await sleep(backoff(response, attempt)); continue; }
      const body = await response.json().catch(() => null) as any;
      if (!response.ok || body?.ok !== true) throw failure(response, body, action);
      return { body, headers: response.headers };
    }
  }

  /** Follows response_metadata.next_cursor until every page is read (bounded). */
  async function paged<T>(method: string, key: string, action: string, params: Record<string, string | number | boolean | undefined> = {}) {
    const rows: T[] = [];
    let cursor = "";
    for (let page = 0; page < MAX_PAGES; page++) {
      const { body } = await call(method, action, { limit: 200, ...params, cursor: cursor || undefined });
      if (Array.isArray(body[key])) rows.push(...body[key]);
      cursor = typeof body.response_metadata?.next_cursor === "string" ? body.response_metadata.next_cursor : "";
      if (!cursor) break;
    }
    return rows;
  }

  return {
    /** Who the token belongs to, and its scopes (from Slack's x-oauth-scopes header; null if absent). */
    async authTest() {
      const { body, headers } = await call("auth.test", "Checking the Slack connection");
      const scopes = headers.get("x-oauth-scopes");
      return {
        teamId: str(body.team_id), team: str(body.team), url: str(body.url),
        botUserId: str(body.user_id), botName: str(body.user), botId: str(body.bot_id),
        scopes: scopes === null ? null : scopes.split(",").map(scope => scope.trim()).filter(Boolean),
      };
    },
    /** Every member of the workspace, deactivated ones included (they carry deleted: true). */
    async listMembers() {
      const users = await paged<any>("users.list", "members", "Listing Slack members");
      return users.map(slackMember).filter((member): member is SlackMember => member !== null);
    },
    /** Whether the workspace's plan has user groups. Other errors (a missing scope, say) are thrown. */
    async userGroupsAvailable() {
      try { await call("usergroups.list", "Checking Slack user groups", { include_users: false, include_count: false, include_disabled: false }); return true; }
      catch (error) { if (error instanceof SlackError && PLAN_ERRORS.has(error.code)) return false; throw error; }
    },
    /** Public channels, and private channels the app is in (Slack shows apps no others). Archived ones included. */
    async listChannels() {
      const rows = await paged<any>("conversations.list", "channels", "Listing Slack channels", { types: "public_channel,private_channel", exclude_archived: false });
      return rows.map(slackChannel).filter((channel): channel is SlackChannel => channel !== null);
    },
    channelMembers: async (channelId: string) => (await paged<unknown>("conversations.members", "members", "Reading a Slack channel's members", { channel: channelId })).filter((id): id is string => typeof id === "string"),
    joinChannel: async (channelId: string) => { await call("conversations.join", "Joining the Slack channel", { channel: channelId }); },
    async createChannel(name: string, isPrivate: boolean) {
      const { body } = await call("conversations.create", "Creating the Slack channel", { name, is_private: isPrivate });
      const channel = slackChannel(body.channel);
      if (!channel) throw new SlackError("Creating the Slack channel failed (unexpected_reply).", "unexpected_reply", 200);
      return channel;
    },
    /** Sets a channel's description (Slack calls it the purpose). The app has to be in the channel. */
    setPurpose: async (channelId: string, purpose: string) => { await call("conversations.setPurpose", "Setting the Slack channel's description", { channel: channelId, purpose: purpose.slice(0, 250) }); },
    /** Adds one person to a channel the app is in. Someone already there counts as added. */
    async invite(channelId: string, userId: string) {
      try { await call("conversations.invite", "Adding someone to the Slack channel", { channel: channelId, users: userId }); }
      catch (error) { if (!(error instanceof SlackError && error.code === "already_in_channel")) throw error; }
    },
    /** Removes one person from a channel. Someone already gone counts as removed. */
    async kick(channelId: string, userId: string) {
      try { await call("conversations.kick", "Removing someone from the Slack channel", { channel: channelId, user: userId }); }
      catch (error) { if (!(error instanceof SlackError && error.code === "not_in_channel")) throw error; }
    },
    /** Every user group with its members, disabled ones included. */
    async listUserGroups() {
      const { body } = await call("usergroups.list", "Listing Slack user groups", { include_users: true, include_disabled: true, include_count: false });
      return (Array.isArray(body.usergroups) ? body.usergroups : []).map(slackUserGroup).filter((group: SlackUserGroup | null): group is SlackUserGroup => group !== null) as SlackUserGroup[];
    },
    userGroupMembers: async (groupId: string) => {
      const { body } = await call("usergroups.users.list", "Reading a Slack user group", { usergroup: groupId, include_disabled: true });
      return (Array.isArray(body.users) ? body.users : []).filter((id: unknown): id is string => typeof id === "string") as string[];
    },
    /** Slack replaces the group's whole member list with this one, so callers send everyone who should stay. */
    setUserGroupMembers: async (groupId: string, userIds: string[]) => { await call("usergroups.users.update", "Updating a Slack user group", { usergroup: groupId, users: userIds.join(",") }); },
    /** Posts plain text (already escaped for Slack) to a channel the app is in, or to a person by user ID (the app's Messages tab). */
    postMessage: async (channel: string, text: string) => { await call("chat.postMessage", "Sending a Slack message", { channel, text, unfurl_links: false, unfurl_media: false }); },
    async createUserGroup({ name, handle, description }: { name: string; handle: string; description?: string }) {
      const { body } = await call("usergroups.create", "Creating a Slack user group", { name, handle, description: description || undefined });
      const group = slackUserGroup(body.usergroup);
      if (!group) throw new SlackError("Creating the Slack user group failed (unexpected_reply).", "unexpected_reply", 200);
      return group;
    },
  };
}
export type SlackClient = ReturnType<typeof createSlackClient>;
