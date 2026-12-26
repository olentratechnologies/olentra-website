import { digest, token } from "../../shared/ids";
import type { ChangeGrant, SessionKey } from "../staff-access/changes";
import type { StaffKeyScope } from "../staff-access/staff-keys";

/**
 * Short-lived staff keys for the staff assistant (docs/staff-assistant.md). The assistant reaches the
 * portal only through the admin MCP server, and that server needs a staff key. One is made for each
 * answer, for the signed-in staff member, kept in this process's memory only (as a hash), and dropped
 * when the answer ends. The staff API then applies that person's current role to every read, exactly
 * as it does for a key an operator created. Nothing is written to the database.
 *
 * A key made here prepares a change only with a grant that names the chat and the question the card
 * belongs to. (An operator can also make a key for another AI tool that prepares them: changes.ts.) No key can approve one: that takes the person's own dashboard connection.
 */
export function createSessionKeys({ now = () => Date.now(), lifetimeMs = 3 * 60_000 }: { now?: () => number; lifetimeMs?: number } = {}) {
  const keys = new Map<string, SessionKey>();
  return {
    issue(accountId: string, scope: StaffKeyScope, change?: ChangeGrant) {
      const at = now();
      // A key whose answer never reported its end (it should always) goes when it expires.
      for (const [hash, key] of keys) if (key.expiresAt!.getTime() <= at) keys.delete(hash);
      const secret = `osk_${token()}`, hash = digest(secret);
      // The id is the same for all of one person's answers, so the staff API's limits count per person.
      keys.set(hash, { id: `ASSISTANT-${scope}-${accountId}`, accountId, label: "Dashboard assistant", scope, readOnly: true, expiresAt: new Date(at + lifetimeMs), tokenHint: secret.slice(-4), ...(change ? { change } : {}) });
      return { secret, revoke: () => { keys.delete(hash); } };
    },
    /** The key behind `bearer`, or null when it isn't one of these (an operator's key is looked up in the database instead). */
    resolve(bearer: string): SessionKey | null {
      if (!keys.size || typeof bearer !== "string") return null;
      const key = keys.get(digest(bearer));
      return key && key.expiresAt!.getTime() > now() ? key : null;
    },
    size: () => keys.size,
  };
}
export type SessionKeys = ReturnType<typeof createSessionKeys>;
