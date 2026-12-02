import { normalizePortalPath, portalPage, type PortalPage } from "./activity-labels";
import { splitByIstDay } from "./activity-time";

/**
 * Who is in the intern portal right now. One process owns its sockets (like the visitor presence
 * tracker), so this is plain in-memory state with an injected clock; the activity service saves
 * what it reports.
 *
 * - A socket is "active" or "idle" as its portal tab reports. The tab decides idleness (no input
 *   for 5 minutes, or hidden); a socket that stays silent longer than `silentMs` counts as idle.
 * - An account is online while any of its sockets is active, idle while all are idle, and keeps its
 *   place for `graceMs` after its last socket closes, so a reload or a server restart doesn't end
 *   the session.
 * - Time is accrued per IST day while at least one socket is connected, and only once the intern
 *   has acknowledged the activity notice.
 */
export type PresenceState = "active" | "idle";

export type PresenceIdentity = {
  accountId: string;
  applicationId: string;
  name: string;
  programId: string;
  program: string;
  /** Application status: Selected, Joined, … */
  stage: string;
  /** Internship status (Active, Completed, Dropped), or null before they join. */
  internStatus: string | null;
  mentorId: string | null;
  test: boolean;
  /** Whether the intern has acknowledged the activity notice; nothing is stored before that. */
  acknowledged: boolean;
  /** The intern's own projects (id → name), used to name project pages. */
  projects: Record<string, string>;
};

/** Shared with the activity service, which saves the session ID on it. */
export type PresenceAccount = {
  identity: PresenceIdentity;
  sessionId: string | null;
};

export type PresenceEvent =
  | { kind: "online"; at: number; account: PresenceAccount; acknowledged: boolean }
  | { kind: "offline"; at: number; account: PresenceAccount; acknowledged: boolean; reason: string; since: number }
  | { kind: "idle" | "active"; at: number; account: PresenceAccount; acknowledged: boolean }
  | { kind: "page"; at: number; account: PresenceAccount; acknowledged: boolean; page: PortalPage };

export type PresenceRow = {
  accountId: string;
  applicationId: string;
  name: string;
  programId: string;
  program: string;
  stage: string;
  internStatus: string | null;
  test: boolean;
  acknowledged: boolean;
  status: "online" | "idle";
  /** False during the grace period after the last tab closed. */
  connected: boolean;
  tabs: number;
  onlineSince: string;
  statusSince: string;
  page: PortalPage | null;
  pageSince: string | null;
  lastSeenAt: string;
};

export type PresenceFlush = { account: PresenceAccount; lastSeenAt: number; days: { day: string; activeMs: number; idleMs: number }[] };

type SocketEntry = { accountId: string; state: PresenceState; path: string | null; lastFrameAt: number; tokens: number; tokensAt: number };

type AccountEntry = PresenceAccount & {
  sockets: Set<string>;
  status: PresenceState;
  statusSince: number;
  onlineSince: number;
  page: PortalPage | null;
  pageSince: number;
  lastSeenAt: number;
  accountedAt: number;
  disconnectedAt: number | null;
  endReason: string | null;
  pending: Map<string, { activeMs: number; idleMs: number }>;
};

/** Frames a tab may send in a burst, and how quickly that allowance refills. */
const BURST = 20, REFILL_MS = 3_000;

export function createPresenceRegistry({ graceMs = 90_000, silentMs = 150_000 }: { graceMs?: number; silentMs?: number } = {}) {
  const sockets = new Map<string, SocketEntry>();
  const accounts = new Map<string, AccountEntry>();
  let retired: AccountEntry[] = [];

  const iso = (at: number) => new Date(at).toISOString();
  const aggregate = (account: AccountEntry): PresenceState => [...account.sockets].some(key => sockets.get(key)?.state === "active") ? "active" : "idle";
  const emit = <T extends PresenceEvent["kind"]>(account: AccountEntry, kind: T, at: number, extra: Record<string, unknown> = {}) =>
    ({ kind, at, account, acknowledged: account.identity.acknowledged, ...extra }) as unknown as PresenceEvent;

  /** Counts the time since the last accrual in the account's current state. Call before any change. */
  function accrue(account: AccountEntry, at: number) {
    if (at <= account.accountedAt) return;
    if (account.sockets.size && account.identity.acknowledged) {
      for (const { day, ms } of splitByIstDay(account.accountedAt, at)) {
        const slot = account.pending.get(day) ?? { activeMs: 0, idleMs: 0 };
        if (account.status === "active") slot.activeMs += ms; else slot.idleMs += ms;
        account.pending.set(day, slot);
      }
    }
    account.accountedAt = at;
  }

  function restatus(account: AccountEntry, at: number, events: PresenceEvent[]) {
    const status = aggregate(account);
    if (status === account.status) return;
    account.status = status;
    account.statusSince = at;
    events.push(emit(account, status, at));
  }

  function setPage(account: AccountEntry, path: string, at: number, events: PresenceEvent[]) {
    if (account.page?.path === path) return;
    const page = portalPage(path, account.identity.projects);
    account.page = page;
    account.pageSince = at;
    events.push(emit(account, "page", at, { page }));
  }

  /** The page of an active tab, else of any tab, after the tab that set it closed or went quiet. */
  function followTabs(account: AccountEntry, at: number, events: PresenceEvent[]) {
    const tabs = [...account.sockets].map(key => sockets.get(key)!).filter(socket => socket?.path);
    const pick = tabs.find(socket => socket.state === "active") ?? tabs[0];
    if (pick?.path) setPage(account, pick.path, at, events);
  }

  function release(key: string, at: number, reason: string, events: PresenceEvent[]) {
    const socket = sockets.get(key);
    if (!socket) return;
    const account = accounts.get(socket.accountId);
    if (account) accrue(account, at);
    sockets.delete(key);
    if (!account) return;
    account.sockets.delete(key);
    if (account.sockets.size) {
      restatus(account, at, events);
      followTabs(account, at, events);
      return;
    }
    account.disconnectedAt = at;
    account.endReason = reason;
    account.lastSeenAt = at;
  }

  function end(account: AccountEntry, at: number, reason: string, events: PresenceEvent[]) {
    accounts.delete(account.identity.accountId);
    retired.push(account);
    events.push(emit(account, "offline", at, { reason, since: account.onlineSince }));
  }

  return {
    /** A socket signed in as an intern. Opening another tab, or coming back within the grace period, continues the session. */
    connect(key: string, identity: PresenceIdentity, at: number): PresenceEvent[] {
      const events: PresenceEvent[] = [];
      const same = sockets.get(key)?.accountId === identity.accountId ? accounts.get(identity.accountId) : undefined;
      if (same) {
        // The same tab signed in again (a token refresh, or another of their applications): nothing else changes.
        accrue(same, at);
        same.identity = { ...identity, acknowledged: identity.acknowledged || same.identity.acknowledged };
        return events;
      }
      release(key, at, "reconnected", events);
      let account = accounts.get(identity.accountId);
      if (!account) {
        account = { identity, sessionId: null, sockets: new Set(), status: "active", statusSince: at, onlineSince: at, page: null, pageSince: at, lastSeenAt: at, accountedAt: at, disconnectedAt: null, endReason: null, pending: new Map() };
        accounts.set(identity.accountId, account);
        events.push(emit(account, "online", at));
      } else {
        accrue(account, at);
        // A fresh read of who they are; an acknowledgement is never taken back by a stale read.
        account.identity = { ...identity, acknowledged: identity.acknowledged || account.identity.acknowledged };
        account.disconnectedAt = null;
        account.endReason = null;
      }
      sockets.set(key, { accountId: identity.accountId, state: "active", path: null, lastFrameAt: at, tokens: BURST, tokensAt: at });
      account.sockets.add(key);
      account.lastSeenAt = at;
      restatus(account, at, events);
      return events;
    },

    /** A tab's report: `state` (active or idle) and the portal page it shows. Invalid parts are ignored. */
    report(key: string, frame: { state?: unknown; path?: unknown }, at: number): PresenceEvent[] {
      const socket = sockets.get(key);
      if (!socket) return [];
      socket.tokens = Math.min(BURST, socket.tokens + (at - socket.tokensAt) / REFILL_MS);
      socket.tokensAt = at;
      if (socket.tokens < 1) return [];
      socket.tokens -= 1;
      const account = accounts.get(socket.accountId);
      if (!account) return [];
      const events: PresenceEvent[] = [];
      accrue(account, at);
      socket.lastFrameAt = at;
      account.lastSeenAt = at;
      if (frame.state === "active" || frame.state === "idle") socket.state = frame.state;
      const path = normalizePortalPath(frame.path);
      if (path) socket.path = path;
      restatus(account, at, events);
      // The page an intern is "on" is the one in their active tab; a background tab doesn't move it.
      if (socket.path && (socket.state === "active" || account.status === "idle")) setPage(account, socket.path, at, events);
      return events;
    },

    /** A socket closed or signed out. The account stays for the grace period. */
    disconnect(key: string, at: number, reason = "closed"): PresenceEvent[] {
      const events: PresenceEvent[] = [];
      release(key, at, reason, events);
      return events;
    },

    /** Quiet tabs become idle; accounts whose grace period ran out go offline (at the moment they left). */
    tick(at: number): PresenceEvent[] {
      const events: PresenceEvent[] = [];
      for (const socket of sockets.values()) {
        if (socket.state !== "active" || at - socket.lastFrameAt <= silentMs) continue;
        const account = accounts.get(socket.accountId);
        if (!account) continue;
        accrue(account, at);
        socket.state = "idle";
        restatus(account, at, events);
      }
      for (const account of [...accounts.values()]) {
        if (account.disconnectedAt !== null && at - account.disconnectedAt >= graceMs) end(account, account.disconnectedAt, account.endReason || "closed", events);
      }
      return events;
    },

    /** Time accrued since the last call, per account and IST day, including accounts that just went offline. */
    drain(at: number): PresenceFlush[] {
      const flushes: PresenceFlush[] = [];
      const take = (account: AccountEntry, lastSeenAt: number) => {
        const days = [...account.pending].map(([day, slot]) => ({ day, ...slot })).filter(day => day.activeMs + day.idleMs > 0);
        account.pending = new Map();
        if (account.identity.acknowledged && (days.length || account.sessionId)) flushes.push({ account, lastSeenAt, days });
      };
      for (const account of accounts.values()) {
        accrue(account, at);
        if (account.sockets.size) account.lastSeenAt = at;
        take(account, account.lastSeenAt);
      }
      for (const account of retired) take(account, account.lastSeenAt);
      retired = [];
      return flushes;
    },

    /** Everyone present, for staff views. Pages stay hidden until the intern has acknowledged the notice. */
    rows(at: number): PresenceRow[] {
      return [...accounts.values()].map(account => {
        const { identity } = account;
        return {
          accountId: identity.accountId, applicationId: identity.applicationId, name: identity.name, programId: identity.programId, program: identity.program,
          stage: identity.stage, internStatus: identity.internStatus, test: identity.test, acknowledged: identity.acknowledged,
          status: account.status === "active" ? "online" as const : "idle" as const,
          connected: account.sockets.size > 0,
          tabs: account.sockets.size,
          onlineSince: iso(account.onlineSince),
          statusSince: iso(account.statusSince),
          page: identity.acknowledged ? account.page : null,
          pageSince: identity.acknowledged && account.page ? iso(account.pageSince) : null,
          lastSeenAt: iso(account.sockets.size ? at : account.lastSeenAt),
        };
      });
    },

    /** The intern acknowledged the notice: from now on their time and pages count. */
    acknowledge(accountId: string, at: number): PresenceAccount | null {
      const account = accounts.get(accountId);
      if (!account) return null;
      accrue(account, at);
      account.identity = { ...account.identity, acknowledged: true };
      return account;
    },

    /** The live page of a present account, for the acknowledgement's first page entry. */
    pageOf(accountId: string) {
      return accounts.get(accountId)?.page ?? null;
    },

    account(accountId: string): PresenceAccount | null {
      return accounts.get(accountId) ?? null;
    },

    has(key: string) {
      return sockets.has(key);
    },

    /** Whether a saved session belongs to someone present in this process. */
    hasSession(sessionId: string) {
      for (const account of accounts.values()) if (account.sessionId === sessionId) return true;
      return retired.some(account => account.sessionId === sessionId);
    },

    size() {
      return { sockets: sockets.size, accounts: accounts.size };
    },
  };
}

export type PresenceRegistry = ReturnType<typeof createPresenceRegistry>;
